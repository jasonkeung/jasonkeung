FROM rust:1-bookworm AS build
WORKDIR /engine
COPY engine/Cargo.* ./
COPY engine/src ./src
RUN cargo build --locked --release

FROM python:3.12-slim-bookworm
WORKDIR /app
RUN pip install --no-cache-dir cryptography==51.0.1 websockets==17.4 && mkdir /data && chown 10001 /data
COPY --from=build /engine/target/release/trading-engine .
COPY --from=build /usr/share/zoneinfo /usr/share/zoneinfo
COPY paper/daemon.py paper/experiments.py paper/weather*.py paper/btc.py paper/follow.py ./
COPY research/btc/capture.py research/btc/spot.py ./research/btc/
USER 10001
HEALTHCHECK --start-period=90s --interval=30s CMD python -c "import os,time,sys;sys.exit(time.time()-os.stat('/data/current.json').st_mtime>120)"
CMD ["python", "-u", "daemon.py"]
