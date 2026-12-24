#!/usr/bin/env bash
# Time catalog queries on a large synthetic archive, using the Release library
# in the bench volume. Usage: catalog.sh [CAMERAS DAYS FILE_SECONDS]
set -euo pipefail
[ $# -eq 3 ] || set -- 64 30 300
docker run --rm --init --cpuset-cpus 0-5 -e build="${BUILD:-Release}" \
    -v "${SOURCE:-$PWD}:/workspace:ro" -v "$PWD/tools:/tools:ro" -v oneberry-bench_build:/workspace/build -w /workspace \
    "${LIGHTNVR_DEV_IMAGE:-oneberry-dev-dev:latest}" bash -c '
set -e
R=build/$build; mkdir -p build/probe
D=$(grep -m1 "^C_DEFINES" $R/CMakeFiles/lightnvr.dir/flags.make | cut -d= -f2-)
SOD=$(find $R -name "libsod.so*" -type f | head -1)
LIBS=$(tr " " "\n" < $R/CMakeFiles/lightnvr.dir/link.txt | grep -E "^-l|^/usr.*\.(a|so)$")
grep -q get_timeline_segments_on include/web/api_handlers_timeline.h && D="$D -DSHARED_CONNECTION"
eval gcc -O2 -Wall -Wextra $D -Iinclude -Iexternal/inih /tools/media-review/catalog.c -Wl,--start-group \
    $R/liblightnvr_lib.a $R/libinih_lib.a $R/libfaac_lib.a -Wl,--end-group $SOD $LIBS -lm \
    -Wl,-rpath,$PWD/$(dirname $SOD) -o build/probe/catalog
exec timeout 280 build/probe/catalog "$@"' _ "$@"
