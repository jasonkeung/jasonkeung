# Jason Keung media worker

The worker uses the R2 BlobStore and PostgreSQL job queue. It writes
`captured_at` when no capture time is already recorded and stores duration,
oriented pixel dimensions, and GPS in `media_assets.metadata`. Photo jobs
publish a JPEG as the `thumbnail` derivative. Video jobs also publish a fast-start MP4
within 1280×720, with AAC when the original has audio. Capture times without a
UTC offset are left unset. The worker does not look up place names.

Edit jobs download each distinct source once and seek to each clip before
decoding. The worker encodes one segment at a time, removes each local source
after its last use, then copies the H.264 video and encodes AAC once. Allow
scratch space for the source files, temporary segments with uncompressed
stereo audio, and the final MP4.

Optional overlays are static text or Drive images, composited in list order
during each affected clip's encode. Timing follows the assembled timeline,
rounded to the nearest 30 fps frame. Positions are top-left coordinates in
fractions of the output frame. Text uses Noto Sans CJK TC Bold in Docker,
supports explicit newlines, and shrinks to fit. Images preserve proportions,
EXIF orientation, and PNG transparency. The worker checks ownership and
verifies the size and ETag of each original before decoding.

Each edit accepts up to 16 layers, each text layer up to 240 characters,
and each image up to 64 MiB and 50 million source pixels. The prepared
layers touching a single clip can total up to 16 million pixels. If an
original-resolution render exceeds this limit, reduce layer widths or
split the clip at the overlay boundaries.

Build from the repository root and test with synthetic media only:

```sh
docker build -f projects/media/worker/Dockerfile -t jasonkeung-media-worker:test projects/media
docker run --rm --network none --cpus 1.5 --memory 1g \
  --mount "type=bind,src=$PWD/projects/media/worker/tests,dst=/app/worker/tests,readonly" \
  jasonkeung-media-worker:test python -m unittest discover -s worker/tests -v
```

## Running the worker

Have the database operator apply the Media schema before starting the worker.
Set `DATABASE_URL` to the same PostgreSQL database used by the Media API. Set
`MEDIA_R2_ACCOUNT_ID`, `MEDIA_R2_ACCESS_KEY_ID`, `MEDIA_R2_SECRET_ACCESS_KEY`,
and `MEDIA_R2_BUCKET` at runtime. Scope the R2 credential to the archive bucket.
[Deployment runbook](../../../docs/deployment.md)

The VPS runs one job at a time by default. Plan for up to 5.5 GiB of scratch
space per active job, separate from the image layers and 1 GiB of reserved
free space. Originals over 5 GiB are rejected and recorded in the queue.
Move the worker to capacity sized for the workload before raising limits.
The container stops claiming on termination and drains active jobs.
Incomplete claims left after a forced stop are retried after six hours,
subject to the job's attempt limit.
