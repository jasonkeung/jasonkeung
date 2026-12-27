FROM python:3.12-slim-bookworm
LABEL org.opencontainers.image.source="https://github.com/jasonkeung/jasonkeung"

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libgomp1 fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --no-create-home mediaworker

WORKDIR /app
RUN python -c "from hashlib import sha256; from pathlib import Path; from urllib.request import urlopen; \
    path = Path('/app/models/campplus_zh_en.onnx'); path.parent.mkdir(); \
    data = urlopen('https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx', timeout=120).read(); \
    assert sha256(data).hexdigest() == '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b', 'CAM++ checksum mismatch'; \
    path.write_bytes(data)" \
    && python -c "from hashlib import sha256; from pathlib import Path; from urllib.request import urlopen; \
    base = 'https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/'; \
    yunet = urlopen(base + 'face_detection_yunet/face_detection_yunet_2023mar.onnx', timeout=120).read(); \
    sface = urlopen(base + 'face_recognition_sface/face_recognition_sface_2021dec.onnx', timeout=120).read(); \
    assert sha256(yunet).hexdigest() == '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4'; \
    assert sha256(sface).hexdigest() == '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79'; \
    Path('/app/models/yunet.onnx').write_bytes(yunet); Path('/app/models/sface.onnx').write_bytes(sface)"
ENV MEDIA_FACE_DETECTOR_MODEL_PATH=/app/models/yunet.onnx \
    MEDIA_FACE_RECOGNIZER_MODEL_PATH=/app/models/sface.onnx
COPY worker/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
COPY worker/runner.py worker/queue.py worker/backfill_audio.py ./worker/
COPY worker/jobs/*.py ./worker/jobs/
COPY backend/media/__init__.py backend/media/config.py backend/media/geo.py backend/media/storage.py backend/media/indexing.py backend/media/languages.py backend/media/captions.py backend/media/providers.py backend/media/schema.py backend/media/voiceprints.py backend/media/voiceprint_catalog.py backend/media/faceprints.py ./backend/media/
COPY backend/migrations/0083_media_people_and_speaker_decisions.sql ./backend/migrations/
COPY backend/migrations/0084_media_living_notes_and_multimodal_search.sql ./backend/migrations/
COPY backend/migrations/0085_media_voiceprints_and_inbox.sql ./backend/migrations/
COPY backend/migrations/0086_media_collections_and_priority.sql ./backend/migrations/
COPY backend/migrations/0087_media_visual_people.sql ./backend/migrations/
COPY backend/migrations/0088_media_edit_sharing.sql ./backend/migrations/
COPY worker/data/ ./worker/data/
RUN mkdir -p /app/data && python -m worker.jobs.geocode --build /app/data/geonames_cities15000.sqlite
ENV MEDIA_GEOCODER_DB_PATH=/app/data/geonames_cities15000.sqlite

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    MEDIA_VOICEPRINT_MODEL_PATH=/app/models/campplus_zh_en.onnx \
    MEDIA_WORKER_SCRATCH=/tmp/media-worker OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1 \
    NVIDIA_DRIVER_CAPABILITIES=video,compute,utility
USER 10001
CMD ["python", "-m", "worker.runner"]
