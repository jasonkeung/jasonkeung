#!/usr/bin/env bash
set -euo pipefail

service=$1
image=$2
case "$service" in
  web) port=80; health=/healthz ;;
  api) port=8000; health=/health ;;
  inference) port=8000; health=/health ;;
  mcp) port=8765; health=/health ;;
  worker)
    test "$(docker run --rm "$image" id -u)" = 10001
    docker run --rm "$image" ffmpeg -version
    docker run --rm "$image" ffprobe -version
    docker run --rm "$image" python -c 'import worker.runner, worker.queue, worker.backfill_audio, backend.media.config, backend.media.storage'
    exit
    ;;
  *) echo "Unknown image service: $service" >&2; exit 1 ;;
esac

if [[ $service == web ]]; then
  docker run --rm --entrypoint nginx "$image" -t
fi

work=$(mktemp -d)
container=
cleanup() {
  local status=$?
  if [[ -n $container ]]; then
    if (( status != 0 )); then docker logs "$container" >&2 || true; fi
    docker rm -f "$container" >/dev/null || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

container=$(docker run --detach --publish "127.0.0.1::$port" "$image")
base="http://$(docker port "$container" "$port/tcp")"
curl -fsS --max-time 5 --retry 12 --retry-all-errors --retry-delay 2 "$base$health" > "$work/health"

case "$service" in
  web)
    curl -fsS -D "$work/headers" "$base/version.json" > "$work/version.json"
    jq -e '.status == "ok" and (.git_sha | type == "string" and length > 0)' "$work/version.json" > /dev/null
    grep -Eiq '^Cache-Control: no-store[[:space:]]*$' "$work/headers"
    curl -fsS -D "$work/headers" "$base/games/wordle" > "$work/wordle.html"
    grep -Fq '<title>Jason Keung</title>' "$work/wordle.html"
    grep -Eiq '^Cache-Control: no-cache[[:space:]]*$' "$work/headers"
    grep -Eiq '^X-Content-Type-Options: nosniff[[:space:]]*$' "$work/headers"
    for manifest in manifest-media.json manifest-media-drive.json; do
      curl -fsS -D "$work/headers" "$base/assets/$manifest" | jq -e 'type == "object"' > /dev/null
      grep -Eiq '^Cache-Control: public, max-age=3600[[:space:]]*$' "$work/headers"
    done
    bundle=$(sed -nE 's#.*src="(/assets/[^"]+-[A-Za-z0-9_-]{8,}\.js)".*#\1#p' "$work/wordle.html")
    test -n "$bundle"
    curl -fsS -D "$work/headers" "$base$bundle" > /dev/null
    grep -Eiq '^Cache-Control: public, max-age=31536000, immutable[[:space:]]*$' "$work/headers"
    test "$(curl -sS -o /dev/null -w '%{http_code}' "$base/assets/does-not-exist.js")" = 404
    ;;
  mcp)
    jq -e '.status == "ok" and (.git_sha | type == "string" and length > 0)' "$work/health" > /dev/null
    ;;
  inference)
    test "$(docker exec "$container" id -un)" = inference
    jq -e '.status == "ok" and (.git_sha | type == "string" and length > 0)' "$work/health" > /dev/null
    ;;
  api)
    test "$(docker exec "$container" id -un)" = media
    docker exec "$container" curl -fsS http://127.0.0.1:8000/health | jq -e '.status == "ok" and (.git_sha | type == "string" and length > 0)' > /dev/null
    ;;
esac
