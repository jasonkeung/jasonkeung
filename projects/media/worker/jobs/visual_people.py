import os
from collections import defaultdict
from io import BytesIO

from PIL import Image

from backend.media.faceprints import configured_face_recognizer, match_face_to_people
from backend.media.storage import StorageError


def _read_image(store, key):
    blob = store.head(key)
    if blob is None or blob.size_bytes == 0:
        raise FileNotFoundError(key)
    try:
        data = store.get_range(key, 0, blob.size_bytes - 1)
    except StorageError:
        if store.head(key) is None:
            raise FileNotFoundError(key) from None
        raise
    with Image.open(BytesIO(data)) as image:
        return image.convert("RGB")


def visual_people_enabled():
    return os.getenv("MEDIA_ENABLE_VISUAL_PEOPLE", "1") != "0"


def process_pending_portraits(queue, store, *, recognizer=None) -> int:
    if not visual_people_enabled():
        return 0
    recognizer = recognizer or configured_face_recognizer()
    if recognizer is None:
        return 0
    processed = 0
    skip_ids = []
    for _ in range(8):
        with queue.pending_portrait(skip_ids=skip_ids) as (conn, portrait):
            if portrait is None:
                break
            embedding, error = None, None
            try:
                image = _read_image(store, portrait["storage_key"])
            except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
                error = "Portrait image is missing or unreadable."
            except StorageError:
                queue.defer_portrait(conn, portrait)
                skip_ids.append(portrait["id"])
                continue
            else:
                try:
                    faces = recognizer.detect_and_embed(image)
                except Exception:
                    queue.defer_portrait(conn, portrait)
                    skip_ids.append(portrait["id"])
                    continue
                if len(faces) == 1:
                    embedding = faces[0]
                elif not faces:
                    error = "No face detected in portrait."
                else:
                    error = "Multiple faces detected. Crop to one person and retry."
            processed += queue.finish_portrait(conn, portrait, embedding, error)
    return processed


def match_visual_people(queue, store, job, asset, scratch, *, recognizer=None) -> None:
    if not visual_people_enabled():
        return
    revision, portraits = queue.visual_portraits(job.owner_id)
    if not portraits:
        queue.save_visual_people_suggestions(job, revision, [])
        return
    recognizer = recognizer or configured_face_recognizer()
    if recognizer is None:
        return
    profiles = defaultdict(list)
    for portrait in portraits:
        profiles[portrait["speaker_id"]].append(portrait["embedding"])
    best = {}
    for frame in queue.visual_frames(job, asset["media_type"]):
        try:
            image = _read_image(store, frame["frame_key"])
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
            continue
        for face in recognizer.detect_and_embed(image):
            if match := match_face_to_people(face, profiles):
                key = (frame["frame_ms"], match["speaker_id"])
                best[key] = max(best.get(key, -1), match["score"])
    queue.save_visual_people_suggestions(job, revision, [
        {"frame_ms": frame_ms, "speaker_id": speaker_id, "score": score}
        for (frame_ms, speaker_id), score in sorted(best.items())
    ])
