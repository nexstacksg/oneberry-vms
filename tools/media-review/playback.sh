#!/usr/bin/env bash
# Play recordings that are still open in a real browser, against the simulated
# cameras. Needs an image with Chromium on top of the dev image:
#   printf 'FROM oneberry-dev-dev\nUSER root\nRUN apt-get update && apt-get install -y chromium\nUSER vscode\n' \
#     | docker build -t oneberry-bench-browser -
# Usage: playback.sh [FRAGMENTED(1|0) [WARMUP_SECONDS]]
set -euo pipefail
docker volume create oneberry-bench_web >/dev/null
docker run --rm --user root -v oneberry-bench_web:/w oneberry-bench-browser chown vscode:vscode /w
# The build goes to a volume, so web/dist in the checkout stays as it is.
[ -n "${SKIP_WEB:-}" ] || docker run --rm -v "$PWD:/workspace" -v oneberry-bench_web:/workspace/web/dist \
    -v oneberry-dev_web_modules:/workspace/web/node_modules -w /workspace/web oneberry-bench-browser \
    npx --no-install vite build >/dev/null
docker run --rm --init --cpuset-cpus "${CPUS:-0-5}" --network oneberry-bench_bench -e TZ=UTC \
    -e LIGHTNVR_GO2RTC_STUN_ENABLED=false -e WATCH_SECONDS="${WATCH_SECONDS:-40}" -v "$PWD:/workspace:ro" \
    -v oneberry-bench_web:/workspace/web/dist:ro \
    -v oneberry-dev_root_modules:/workspace/node_modules:ro -v oneberry-bench_build:/workspace/build \
    -v oneberry-bench_clips:/clips:ro -v /var/lib/lightnvr/data -w /workspace oneberry-bench-browser \
    python3 tools/media-review/playback.py "${1:-1}" "${2:-20}" "build/results/playback-${1:-1}"
