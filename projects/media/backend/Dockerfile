FROM python:3.12-slim-bookworm
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.source="https://github.com/jasonkeung/jasonkeung"
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 GIT_SHA=${GIT_SHA}
WORKDIR /app

# Coolify uses curl inside the container to probe /health.
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --uid 10001 --create-home media

COPY main.py serve.py db.py supabase_auth.py ./
COPY analytics/ analytics/
COPY media/ media/
COPY migrations/0083_media_people_and_speaker_decisions.sql migrations/
COPY migrations/0084_media_living_notes_and_multimodal_search.sql migrations/
COPY migrations/0085_media_voiceprints_and_inbox.sql migrations/
COPY migrations/0086_media_collections_and_priority.sql migrations/
COPY migrations/0087_media_visual_people.sql migrations/
COPY migrations/0088_media_edit_sharing.sql migrations/
COPY migrations/0089_analytics_events.sql migrations/
COPY connections/ connections/
COPY wordhunt/ wordhunt/
COPY wordle/ wordle/

USER 10001
EXPOSE 8000
CMD ["python", "serve.py"]
