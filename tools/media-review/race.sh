#!/usr/bin/env bash
# Run recording tests under ThreadSanitizer. Use from the repository root with
# the dev container up. The tests run in a throwaway container because TSan
# needs address randomisation off, which Docker's default seccomp profile blocks.
# SOD is left out: its startup code cannot run under TSan.
set -euo pipefail
tests=("$@")
[ $# -gt 0 ] || tests=(test_recording_writer_lifetime test_profile_reader test_mp4_writer_watchdog
    test_mp4_recovery_watchdog test_recording_capacity test_thread_utils test_packet_buffer
    test_media_diagnostics)
image=${LIGHTNVR_DEV_IMAGE:-oneberry-dev-dev:latest}
volume=${LIGHTNVR_BUILD_VOLUME:-oneberry-dev_build}
run=(docker run --rm --network none -v "$PWD:/workspace" -v "$volume:/workspace/build" -w /workspace)
"${run[@]}" "$image" bash -c 'cmake -S . -B build/Tsan -DCMAKE_BUILD_TYPE=RelWithDebInfo \
    -DENABLE_TSAN=ON -DENABLE_SOD=OFF -DENABLE_LITERT=OFF -DBUILD_TESTS=ON >/dev/null &&
    cmake --build build/Tsan --parallel 10 --target "$@" 2>&1 | grep -E "error:|\*\*\*" ; exit "${PIPESTATUS[0]}"' _ "${tests[@]}" < /dev/null
"${run[@]}" --security-opt seccomp=unconfined "$image" bash -c '
    failed=0; declare -A pids
    for t in "$@"; do
        setarch -R timeout 100 "build/Tsan/bin/$t" < /dev/null > "/tmp/$t.log" 2>&1 & pids[$t]=$!
    done
    for t in "$@"; do
        if wait "${pids[$t]}"; then echo "ok   $t"
        else echo "FAIL $t"; tail -40 "/tmp/$t.log"; failed=1; fi
    done
    exit $failed' _ "${tests[@]}"
