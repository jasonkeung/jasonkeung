#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 || ! -s $1 ]]; then
  echo 'Usage: qa.sh path/to/candidate.mp4' >&2
  exit 2
fi
video=$(realpath -- "$1")
out="${video%.*}.qa"
style=$(cd "$(dirname "$0")/../../../.agents/skills/kurzgesagt-style-explainer" && pwd)
exec 9>>/tmp/kurzgesagt-heavy.lock
flock -x 9
export TMPDIR=/tmp OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
export OPENCV_FOR_THREADS_NUM=1 OPENCV_FFMPEG_CAPTURE_OPTIONS='threads;1'
mkdir -p "$out"
qa=(nice -n 10 uv run --no-project --with opencv-python-headless --with numpy python)
"${qa[@]}" "$style/tools/render_glitches.py" "$video" | tee "$out/glitches.txt"
"${qa[@]}" "$style/tools/style_metrics.py" "$video" "$out/metrics.json" --fps 10
"${qa[@]}" "$style/tools/similarity.py" score "$style/reference/ref_profile.json" "$out/metrics.json" > "$out/score.json"
duration=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$video")
nice -n 10 ffmpeg -y -v error -threads 1 -filter_threads 1 -i "$video" \
  -vf "fps=9/$duration:start_time=0,scale=360:-2,tile=3x3" -frames:v 1 -threads 1 "$out/contact.png"
grep -Eq 'frames [1-9][0-9]* glitch frames: \[\]$' "$out/glitches.txt"
