#!/usr/bin/env bash
# Compare the normal and fragmented MP4 writers on generated H.264, HEVC and AAC
# clips. Uses the Debug build in the dev container. Usage: format.sh [CONTAINER]
set -euo pipefail
docker exec -i "${1:-oneberry-dev-dev-1}" bash -c '
set -e
cd /workspace
R=build/Debug
work=$(mktemp -d); trap "rm -rf $work" EXIT
D=$(grep -m1 "^C_DEFINES" $R/CMakeFiles/lightnvr.dir/flags.make | cut -d= -f2-)
SOD=$(find $R -name "libsod.so*" -type f | head -1)
LIBS=$(tr " " "\n" < $R/CMakeFiles/lightnvr.dir/link.txt | grep -E "^-l|^/usr.*\.(a|so)$")
eval gcc -g -O1 -fsanitize=address,undefined -Wall -Wextra $D -Iinclude -Iexternal/inih tools/media-review/format.c \
    -Wl,--start-group $R/liblightnvr_lib.a $R/libinih_lib.a $R/libfaac_lib.a -Wl,--end-group $SOD $LIBS -lm \
    -Wl,-rpath,$PWD/$(dirname "$SOD") -o $work/format
python3 -I tools/media-review/format.py $work/format $work
'
