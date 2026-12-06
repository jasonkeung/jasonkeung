#!/usr/bin/env bash
set -euo pipefail

service=$1
image=$2
case "$service" in
  web) port=80; health=/healthz ;;
  personal-agent) port=3030; health=/healthz ;;
  api) port=8000; health=/health ;;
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

args=()
if [[ $service == personal-agent ]]; then
  container="personal-agent-no-auth-${work##*/}"
  status=0
  timeout --kill-after=5s 15s docker run --rm --name "$container" "$image" > "$work/no-auth.log" 2>&1 || status=$?
  if (( status != 1 )) ||
    ! grep -q '^Error: PERSONAL_AGENT_AUTH_TOKEN is required when NODE_ENV=production\.' "$work/no-auth.log"; then
    echo "Expected the Personal Agent image to exit with an auth configuration error." >&2
    cat "$work/no-auth.log" >&2
    exit 1
  fi
  container=
  # Use a non-default port to verify the Docker healthcheck honors PORT.
  port=3031
  args=(-e PORT="$port" -e PERSONAL_AGENT_AUTH_TOKEN=ci-smoke-token)
fi
container=$(docker run --detach --publish "127.0.0.1::$port" "${args[@]}" "$image")
base="http://$(docker port "$container" "$port/tcp")"
curl -fsS --max-time 5 --retry 12 --retry-all-errors --retry-delay 2 "$base$health"

case "$service" in
  web)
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
  personal-agent)
    test "$(curl -sS -o /dev/null -w '%{http_code}' "$base/api/channels")" = 401
    test "$(curl -sS -H 'Authorization: Bearer ci-smoke-token' -o "$work/channels.json" \
      -w '%{http_code}' "$base/api/channels")" = 200
    grep -Fq '"slug":"inbox"' "$work/channels.json"
    mapfile -d '' -t health_command < <(docker inspect "$container" \
      --format '{{json .Config.Healthcheck.Test}}' | jq -j '.[] | ., "\u0000"')
    test "${health_command[0]}" = CMD
    docker exec "$container" "${health_command[@]:1}"
    ;;
  api)
    test "$(docker exec "$container" id -un)" = media
    docker exec "$container" curl -fsS http://127.0.0.1:8000/health
    ;;
esac
