#!/usr/bin/env bash
# Compare ways to write many recordings to one disk. Synthetic; see storage.c.
# Every file is unlinked at once, so nothing is left behind.
# Usage: storage.sh DEVICE "WRITERS..." [WRITE_MB_PER_S WRITES_PER_S]
#   DEVICE is the block device behind Docker's volumes, e.g. /dev/sdd. The two
#   limits slow it down for this container only.
set -euo pipefail
device=$1 writers=$2
limits=()
[ $# -lt 4 ] || limits=(--device-write-bps "$device:${3}mb" --device-write-iops "$device:$4")
docker run --rm --init --cpuset-cpus 0-5 --ulimit nofile=65536 "${limits[@]}" -e writers="$writers" \
    -e modes="${MODES:-direct:1 gate:4 queue:4}" -e seconds="${SECONDS_EACH:-12}" \
    -v "$PWD/tools/media-review:/src:ro" -v oneberry-bench_check:/disk \
    "${LIGHTNVR_DEV_IMAGE:-oneberry-dev-dev:latest}" bash -c '
gcc -O2 -Wall -Wextra /src/storage.c -o /tmp/storage -lpthread
work=$(mktemp -d /disk/storage-XXXXXX); trap "rm -rf $work" EXIT
for n in $writers; do for mode in $modes; do
    /tmp/storage "$work" "$n" 500000 "$seconds" 5 "${mode%:*}" "${mode#*:}"
    sync -f "$work"
done; done'
