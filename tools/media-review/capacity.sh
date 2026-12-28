#!/usr/bin/env bash
# Phase 8: raise the number of simulated cameras until something gives, then
# load the highest passing step with viewers, look-backs and faults. Run from the
# repository root, on an otherwise idle machine. 256 cameras write about 230 MB/s
# here, so check the free space of the real disk first.
# Usage: capacity.sh NAME CONDITION [baseline.py options]   one run
#        capacity.sh                                        the whole ladder
# The ladder runs both formats at every load and goes on after a failure. The
# exit status is 0 only when every run passed.
set -uo pipefail
source tools/media-review/bench-run.sh
if [ $# -gt 0 ]; then run "$@"; exit; fi
for cameras in ${LADDER:-32 64 128 192 256}; do
    for format in faststart hybrid; do
        run "ladder-$format-$cameras" record --format "$format" --cameras "$cameras" --check 8 --warmup 60 --seconds 90
    done
done
for cameras in ${LIGHT_LADDER-256 512}; do
    for format in faststart hybrid; do
        run "light-$format-$cameras" record --format "$format" --cameras "$cameras" --source cam02 --check 8 --warmup 90 --seconds 90
    done
done
exit $failed
