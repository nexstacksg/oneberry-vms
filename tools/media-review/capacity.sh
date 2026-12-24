#!/usr/bin/env bash
# Phase 8: raise the number of simulated cameras until something gives, then
# load the highest passing step with viewers, look-backs and faults. Run from the
# repository root, on an otherwise idle machine. 256 cameras write about 230 MB/s
# here, so check the free space of the real disk first.
# Usage: capacity.sh NAME [baseline.py options]   one run
#        capacity.sh                              the whole ladder
set -uo pipefail
run() {
    local name=$1; shift
    echo "$(date +%T) $name"
    docker compose -f tools/media-review/compose.yml run --rm -T recorder \
        python3 tools/media-review/baseline.py "$@" --out "build/results/$name" >/dev/null || echo "$name FAILED"
}
if [ $# -gt 0 ]; then run "$@"; exit; fi
for cameras in 32 64 128 192 256; do
    run "ladder-$cameras" record --cameras "$cameras" --check 8 --warmup 60 --seconds 90
done
for cameras in 256 512; do
    run "light-$cameras" record --cameras "$cameras" --source cam02 --check 8 --warmup 90 --seconds 90
done
