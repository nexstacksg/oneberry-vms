#!/usr/bin/env bash
# Build the capacity probe against the Release library in the bench volume and
# print lock use by writer count. Usage: admission.sh LABEL
set -euo pipefail
label=${1:?usage: admission.sh LABEL}
docker run --rm --init --cpuset-cpus 0-5 --ulimit nofile=65536 -e label="$label" -e build="${BUILD:-Release}" \
    -v "$PWD:/workspace:ro" -v oneberry-bench_build:/workspace/build -w /workspace \
    "${LIGHTNVR_DEV_IMAGE:-oneberry-dev-dev:latest}" bash -c '
set -e
R=build/${build:-Release}; mkdir -p build/probe "build/results/admission-$label"
D=$(grep -m1 "^C_DEFINES" $R/CMakeFiles/lightnvr.dir/flags.make | cut -d= -f2-)
SOD=$(find $R -name "libsod.so*" -type f | head -1)
LIBS=$(tr " " "\n" < $R/CMakeFiles/lightnvr.dir/link.txt | grep -E "^-l|^/usr.*\.(a|so)$")
probe=build/probe/admission-$label
eval gcc -O2 -Wall -Wextra $D -Iinclude -Iexternal/inih tools/media-review/admission.c -Wl,--start-group \
    $R/liblightnvr_lib.a $R/libinih_lib.a $R/libfaac_lib.a -Wl,--end-group $SOD $LIBS -lm \
    -Wl,-rpath,$PWD/$(dirname $SOD) -o $probe
export LIGHTNVR_MEDIA_DIAGNOSTICS=1
out=build/results/admission-$label
# Static claims, then a quota with files growing by 20 KB a check (0.5 MB/s).
for mode in static growing; do
    extra=(); [ $mode = static ] || extra=(1000000000000000 20000)
    for r in 1 2; do for n in 64 256 512 1024; do
        $probe $n 25 3 "${extra[@]}" 2>$out/$mode-$n-$r.txt | grep writers >$out/$mode-$n-$r.json || echo "$mode $n failed"
    done; done
done
python3 -I - "$out" <<PY
import json,re,sys
for mode in ("static","growing"):
    for n in (64,256,512,1024):
        for r in (1,2):
            base=f"{sys.argv[1]}/{mode}-{n}-{r}"
            try: j=json.load(open(base+".json"))
            except ValueError: continue
            t=open(base+".txt").read()
            def g(name): return sum(float(v) for v in re.findall(rf"lightnvr_media_{name}\{{operation=\x22(?:admit|written)\x22\}} (\S+)",t))
            hold=g("recording_lock_hold_seconds_sum"); wait=g("recording_lock_wait_seconds_sum"); count=g("recording_lock_hold_seconds_count")
            checks=j["achieved_per_s"]*3
            late,rate=j["late_percent"],j["achieved_per_s"]
            print(f"{mode:8} {n:5} busy {100*hold/3:5.1f}%  locks/check {count/checks:4.2f}  wait/check {1e6*wait/checks:7.1f} us  late {late:5.2f}%  achieved {rate:.0f}/{n*25}")
PY'
