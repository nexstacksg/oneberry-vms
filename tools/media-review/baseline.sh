#!/usr/bin/env bash
# Run the Phase 0 conditions one at a time from the repository root.
# Overlapping runs would compete for the CPU and disk being measured.
set -uo pipefail
source tools/media-review/bench-run.sh
# The relay monitor only checks data flow 120 s after a stream connects.
run idle idle --warmup 20 --seconds 60
run ingest ingest --warmup 150 --seconds 120
run record-a record --warmup 150 --seconds 600
run record-off record --warmup 150 --seconds 600 --no-diagnostics
run viewer viewer --warmup 150 --seconds 600
run record-b record --warmup 150 --seconds 600 --restart
echo "$(date +%T) done"
exit $failed
