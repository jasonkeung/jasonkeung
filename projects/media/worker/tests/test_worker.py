import json
import subprocess
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from unittest import TestCase
from uuid import UUID

from PIL import Image
from PIL.ExifTags import GPS, IFD, Base
from PIL.TiffImagePlugin import IFDRational, ImageFileDirectory_v2
from pillow_heif import from_pillow

from backend.media.storage import Blob
from worker.queue import Job, MediaQueue
from worker.runner import execute, poll

ASSET_ID = UUID(int=1)
ORIGINAL = "camera/DCIM/object"
THUMB = f"derivatives/{ASSET_ID}/thumb.jpg"
PROXY = f"derivatives/{ASSET_ID}/proxy_720p.mp4"
AUDIO = f"derivatives/{ASSET_ID}/audio.m4a"


def make_job(job_type, attempt=1):
    return Job(
        "test-job",
        "test-owner",
        ASSET_ID,
        job_type,
        attempt,
        3,
        "test-worker",
        "2026-01-01T00:00:00+00:00",
    )


class FakeBlobStore:
    def __init__(self, content):
        self.objects = {ORIGINAL: (content, "application/octet-stream")}
        self.uploads = []
        self.reads = 0
        self.fail_upload = None

    def head(self, key):
        if key in self.objects:
            content, content_type = self.objects[key]
            return Blob(key, len(content), "test-etag", content_type)
        return None

    def get_range(self, key, start, end):
        self.reads += 1
        return self.objects[key][0][start : end + 1]

    def put_if_absent(self, key, body, *, content_type):
        if key == self.fail_upload:
            raise RuntimeError("private input must not leak into the job record")
        if key in self.objects:
            raise AssertionError(f"Attempted to replace {key}")
        self.uploads.append(key)
        self.objects[key] = (body.read(), content_type)
        return True


class FakeQueue:
    def __init__(self, content, media_type, filename):
        self.original = {
            "storage_key": ORIGINAL,
            "size_bytes": len(content),
            "etag": "test-etag",
            "media_type": media_type,
            "filename": filename,
            "metadata": {"kept": 1},
        }
        self.derivatives = {}
        self.completions = []
        self.enqueued = []

    def asset(self, _job):
        return self.original

    def update_asset(self, _job, values):
        self.original.update({**values, "metadata": {**self.original["metadata"], **values.get("metadata", {})}})

    def upsert_derivatives(self, _job, keys):
        self.derivatives.update(keys)

    def request_clip_understanding(self, job):
        self.enqueue_asset_job(job, "synthesize_clip")

    def enqueue_asset_job(self, _job, job_type, payload=None, *, requeue=False):
        self.enqueued.append((job_type, payload))

    def finish(self, job, error):
        self.completions.append((job, error))
        return True


class MediaJobsTest(TestCase):
    @classmethod
    def setUpClass(cls):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "clip.mov"
            subprocess.run(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=1600x900:rate=10",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=440",
                    "-t",
                    "1",
                    "-c:v",
                    "libx264",
                    "-threads",
                    "2",
                    "-c:a",
                    "aac",
                    "-movflags",
                    "use_metadata_tags",
                    "-metadata",
                    "com.apple.quicktime.creationdate=2024-02-03T04:05:06-08:00",
                    "-metadata",
                    "com.apple.quicktime.location.iso6709=+37.5000-122.2500+010.0/",
                    str(path),
                ],
                check=True,
            )
            cls.video = path.read_bytes()

    def setUp(self):
        self.scratch = Path(self.enterContext(TemporaryDirectory()))

    def exercise(self, queue, store, job_type, attempt=1):
        execute(queue, store, make_job(job_type, attempt), self.scratch)
        self.assertEqual(list(self.scratch.iterdir()), [])
        return queue.completions[-1][1]

    def test_quicktime_metadata_and_gps_are_recorded(self):
        queue = FakeQueue(self.video, "video", "clip.mov")
        self.assertIsNone(
            self.exercise(queue, FakeBlobStore(self.video), "extract_metadata")
        )
        self.assertEqual(queue.original["captured_at"], "2024-02-03T12:05:06+00:00")
        self.assertEqual(
            queue.original["metadata"],
            {
                "kept": 1,
                "width": 1600,
                "height": 900,
                "duration_sec": 1.0,
                "gps_lat": 37.5,
                "gps_lon": -122.25,
                "location_label": "San Carlos, CA",
                "geonames_id": 5391760,
            },
        )

    def test_video_proxy_is_fast_start_and_partial_upload_resumes(self):
        queue = FakeQueue(self.video, "video", "clip.mov")
        store = FakeBlobStore(self.video)
        store.fail_upload = PROXY
        self.assertEqual(self.exercise(queue, store, "generate_proxy"), "RuntimeError")
        self.assertEqual(store.uploads, [THUMB])
        self.assertEqual(queue.derivatives, {})

        store.fail_upload = None
        self.assertIsNone(self.exercise(queue, store, "generate_proxy", 2))
        reads = store.reads
        self.assertIsNone(self.exercise(queue, store, "generate_proxy", 3))
        self.assertEqual(store.reads, reads)
        self.assertEqual(store.uploads, [THUMB, PROXY, AUDIO])
        self.assertEqual(
            queue.derivatives,
            {"thumbnail": THUMB, "proxy": PROXY, "audio": AUDIO},
        )

        thumb, jpeg_type = store.objects[THUMB]
        with Image.open(BytesIO(thumb)) as photo:
            self.assertEqual(
                (photo.format, photo.size, jpeg_type),
                ("JPEG", (640, 360), "image/jpeg"),
            )
        proxy, mp4_type = store.objects[PROXY]
        self.assertEqual(mp4_type, "video/mp4")
        self.assertLess(proxy.index(b"moov"), proxy.index(b"mdat"))
        path = self.scratch / "proxy.mp4"
        path.write_bytes(proxy)
        streams = json.loads(
            subprocess.check_output(
                ["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(path)]
            )
        )["streams"]
        video, audio = streams
        self.assertEqual((video["codec_name"], video["pix_fmt"]), ("h264", "yuv420p"))
        self.assertEqual((video["width"], video["height"]), (1280, 720))
        self.assertEqual(audio["codec_name"], "aac")

    def test_jpeg_exif_orientation_and_gps_do_not_leak_into_preview(self):
        exif = Image.Exif()
        exif[Base.Orientation] = 6
        exif[IFD.Exif] = {
            Base.DateTimeOriginal: "2024:02:03 04:05:06",
            Base.OffsetTimeOriginal: "+02:00",
        }
        exif[IFD.GPSInfo] = {
            GPS.GPSLatitudeRef: "S",
            GPS.GPSLatitude: (IFDRational(37), IFDRational(30), IFDRational(0)),
            GPS.GPSLongitudeRef: "E",
            GPS.GPSLongitude: (IFDRational(122), IFDRational(15), IFDRational(0)),
        }
        encoded = BytesIO()
        with Image.new("RGB", (900, 600), "blue") as photo:
            photo.save(encoded, format="JPEG", exif=exif)
        content = encoded.getvalue()
        queue = FakeQueue(content, "image", "photo.jpg")
        store = FakeBlobStore(content)
        self.assertIsNone(self.exercise(queue, store, "extract_metadata"))
        self.assertEqual(queue.original["captured_at"], "2024-02-03T02:05:06+00:00")
        self.assertEqual(
            queue.original["metadata"],
            {
                "kept": 1,
                "width": 600,
                "height": 900,
                "gps_lat": -37.5,
                "gps_lon": 122.25,
            },
        )
        self.assertIsNone(self.exercise(queue, store, "generate_proxy"))
        self.assertEqual(queue.derivatives, {"thumbnail": THUMB})
        with Image.open(BytesIO(store.objects[THUMB][0])) as preview:
            self.assertEqual((preview.format, preview.size), ("JPEG", (427, 640)))
            self.assertFalse(preview.getexif())

    def test_heic_dimensions_use_item_transforms_not_legacy_orientation(self):
        encoded = BytesIO()
        exif = Image.Exif()
        exif[Base.Orientation] = 6
        with Image.new("RGB", (64, 48), "red") as photo:
            photo.info["exif"] = exif.tobytes()
            from_pillow(photo).save(encoded, quality=80)
        content = encoded.getvalue()
        queue = FakeQueue(content, "image", "photo.heic")
        store = FakeBlobStore(content)
        self.assertIsNone(self.exercise(queue, store, "extract_metadata"))
        self.assertEqual(
            queue.original["metadata"], {"kept": 1, "width": 64, "height": 48}
        )
        self.assertIsNone(self.exercise(queue, store, "generate_proxy"))
        with Image.open(BytesIO(store.objects[THUMB][0])) as preview:
            self.assertEqual((preview.format, preview.size), ("JPEG", (64, 48)))

    def test_anamorphic_video_derivatives_preserve_display_aspect(self):
        path = self.scratch / "anamorphic.mov"
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=720x480:rate=10",
                "-vf",
                "setsar=32/27",
                "-t",
                "1",
                "-c:v",
                "libx264",
                "-threads",
                "2",
                str(path),
            ],
            check=True,
        )
        content = path.read_bytes()
        path.unlink()
        queue = FakeQueue(content, "video", "anamorphic.mov")
        store = FakeBlobStore(content)
        self.assertIsNone(self.exercise(queue, store, "generate_proxy"))
        with Image.open(BytesIO(store.objects[THUMB][0])) as preview:
            self.assertAlmostEqual(preview.width / preview.height, 16 / 9, delta=0.01)
        path.write_bytes(store.objects[PROXY][0])
        fields = subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=sample_aspect_ratio,display_aspect_ratio",
                "-of",
                "json",
                str(path),
            ]
        )
        stream = json.loads(fields)["streams"][0]
        width, height = map(int, stream["display_aspect_ratio"].split(":"))
        self.assertEqual(stream["sample_aspect_ratio"], "1:1")
        self.assertAlmostEqual(width / height, 16 / 9, delta=0.01)

    def test_dng_without_a_displayable_tiff_preview(self):
        directory = ImageFileDirectory_v2()
        for tag, field_type, value in (
            (50706, 1, b"\x01\x04\x00\x00"),  # DNGVersion
            (50707, 1, b"\x01\x01\x00\x00"),  # DNGBackwardVersion
            (33421, 3, (2, 2)),  # CFARepeatPatternDim
            (33422, 1, b"\x00\x01\x01\x02"),  # CFAPattern
            (50708, 2, "Synthetic Camera"),  # UniqueCameraModel
            (50717, 4, 65535),  # WhiteLevel
        ):
            directory.tagtype[tag] = field_type
            directory[tag] = value
        encoded = BytesIO()
        with Image.new("I;16", (128, 96), 16384) as photo:
            photo.save(encoded, format="TIFF", tiffinfo=directory)
        content = bytearray(encoded.getvalue())
        ifd = int.from_bytes(content[4:8], "little")
        count = int.from_bytes(content[ifd : ifd + 2], "little")
        for start in range(ifd + 2, ifd + 2 + count * 12, 12):
            if int.from_bytes(content[start : start + 2], "little") == 262:
                # Replace the grayscale TIFF photometric tag with DNG's Bayer CFA tag.
                content[start + 8 : start + 10] = (32803).to_bytes(2, "little")
                break
        content = bytes(content)
        queue = FakeQueue(content, "image", "photo.dng")
        store = FakeBlobStore(content)
        self.assertIsNone(self.exercise(queue, store, "extract_metadata"))
        self.assertEqual(
            queue.original["metadata"], {"kept": 1, "width": 128, "height": 96}
        )
        self.assertIsNone(self.exercise(queue, store, "generate_proxy"))
        with Image.open(BytesIO(store.objects[THUMB][0])) as preview:
            self.assertEqual((preview.format, preview.mode), ("JPEG", "RGB"))


class QueueTest(TestCase):
    def test_direct_connection_can_expose_non_callable_connection_attribute(self):
        class FakeConn:
            @property
            def connection(self):
                return self

        connection = FakeConn()
        with MediaQueue(connection)._conn() as checked_out:
            self.assertIs(checked_out, connection)

    def test_retry_backoff_and_terminal_failure_use_the_exact_claim(self):
        calls = []

        class FakeCursor:
            def fetchone(self):
                return {"id": "test-job"}

        class FakeConn:
            def execute(self, sql, params):
                calls.append((sql, params))
                return FakeCursor()

        queue = MediaQueue(FakeConn())
        for attempt in (1, 2, 3):
            self.assertTrue(
                queue.finish(make_job("generate_proxy", attempt), "failed")
            )

        first, second, third = (params for _sql, params in calls)
        self.assertEqual([first[0], second[0], third[0]], ["queued", "queued", "failed"])
        self.assertIsNone(first[4])
        self.assertIsNone(first[5])
        issued = third[5]
        self.assertAlmostEqual((first[2] - issued).total_seconds(), 30, delta=1)
        self.assertAlmostEqual((second[2] - issued).total_seconds(), 60, delta=1)
        self.assertIsNone(third[2])
        for sql, params in calls:
            self.assertIn("UPDATE media_jobs", sql)
            self.assertIn("status = 'running'", sql)
            self.assertEqual(params[-4:], (
                "test-job", "test-owner", "test-worker", "2026-01-01T00:00:00+00:00",
            ))

    def test_shutdown_drains_the_only_active_job_without_claiming_more(self):
        started, allow_finish, shutdown = Event(), Event(), Event()

        class BlockingQueue(FakeQueue):
            claims = 0

            def recover_expired(self, _job_types):
                return

            def claim(self, _worker_id, job_types):
                self.claims += 1
                if self.claims == 1 and "generate_proxy" in job_types:
                    return make_job("generate_proxy")
                return None

            def asset(self, job):
                started.set()
                if not allow_finish.wait(5):
                    raise TimeoutError
                return super().asset(job)

        queue = BlockingQueue(b"", "audio", "audio.wav")
        with TemporaryDirectory() as directory:
            thread = Thread(
                target=poll,
                args=(queue, FakeBlobStore(b""), Path(directory), shutdown, 1),
                daemon=True,
            )
            thread.start()
            try:
                self.assertTrue(started.wait(5))
                shutdown.set()
                self.assertTrue(thread.is_alive())
            finally:
                shutdown.set()
                allow_finish.set()
                thread.join(5)
        self.assertFalse(thread.is_alive())
        self.assertEqual(queue.claims, 1)
        self.assertEqual(queue.completions, [(make_job("generate_proxy"), None)])
