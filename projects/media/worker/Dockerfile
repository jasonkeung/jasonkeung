FROM python:3.12-slim-bookworm
LABEL org.opencontainers.image.source="https://github.com/jasonkeung/jasonkeung"

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libgomp1 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --no-create-home mediaworker

WORKDIR /app
COPY worker/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
COPY worker/runner.py worker/queue.py worker/backfill_audio.py ./worker/
COPY worker/jobs/*.py ./worker/jobs/
COPY backend/media/__init__.py backend/media/config.py backend/media/storage.py backend/media/indexing.py backend/media/languages.py backend/media/captions.py backend/media/providers.py backend/media/schema.py ./backend/media/
COPY backend/migrations/0083_media_people_and_speaker_decisions.sql ./backend/migrations/
COPY backend/migrations/0084_media_living_notes_and_multimodal_search.sql ./backend/migrations/

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    MEDIA_WORKER_SCRATCH=/tmp/media-worker OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1
USER 10001
CMD ["python", "-m", "worker.runner"]
