# Sourced by the benchmark scripts. A run counts only when its runner succeeds
# and also says that the measurements passed.
failed=0
run() {
    local name=$1 output status; shift
    echo "$(date +%T) $name"
    output=$(docker compose -f tools/media-review/compose.yml run --rm -T recorder \
        python3 tools/media-review/baseline.py "$@" --out "build/results/$name")
    status=$?
    if [ $status -eq 0 ] && ! grep -q '^ "result": "pass"' <<<"$output"; then
        echo "$name returned no passing summary" >&2
        status=3
    fi
    if [ $status -eq 0 ]; then
        echo "$name passed"
    else
        echo "$name FAILED with status $status"
        sed -n '/^ "failures": \[/,/^ \]/p' <<<"$output"
        failed=1
    fi
    return $status
}
