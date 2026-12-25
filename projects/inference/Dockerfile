FROM python:3.12-slim-bookworm
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.source="https://github.com/jasonkeung/jasonkeung"
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 INFERENCE_DATA_DIR=/data/inference GIT_SHA=${GIT_SHA}
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && useradd --uid 10001 --create-home inference \
    && install -d -m 0700 -o inference -g inference /data/inference

COPY main.py ./
COPY inference/ inference/

USER 10001
EXPOSE 8000
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
