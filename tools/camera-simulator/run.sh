#!/usr/bin/env bash
set -euo pipefail

cache="/workspace/build/${SIMULATOR_MODE:-full}"
children=()
relay=""
shutdown() {
    trap - TERM INT
    for pid in "${children[@]}"; do
        kill "$pid" 2>/dev/null || true
    done
    for pid in "${children[@]}"; do
        wait "$pid" || true
    done
    if [[ -n $relay ]]; then
        kill "$relay" 2>/dev/null || true
        wait "$relay" || true
    fi
}
trap shutdown EXIT
trap 'exit 0' TERM INT

python3 prepare.py &
children=($!)
wait "$!"
children=()

go2rtc -config "$cache/go2rtc.yaml" &
relay=$!
curl -fs --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:1984/api/streams >/dev/null
python3 control.py &
children=($!)
wait -n
exit 1
