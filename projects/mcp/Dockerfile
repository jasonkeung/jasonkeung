# syntax=docker/dockerfile:1
FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.source="https://github.com/jasonkeung/jasonkeung"

RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 mcp \
    && useradd --uid 10001 --gid mcp --create-home mcp \
    && install -d -o mcp -g mcp /data

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=0 \
    MONARCH_SESSION_DIR=/data \
    MCP_HTTP_HOST=0.0.0.0 \
    MCP_HTTP_PORT=8765 \
    GIT_SHA=${GIT_SHA}

WORKDIR /app

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-install-project --no-dev

COPY app.py ./
COPY monarch/ monarch/
COPY oura/ oura/
COPY eightsleep/ eightsleep/

USER 10001:10001
EXPOSE 8765
CMD ["/app/.venv/bin/python", "app.py"]
