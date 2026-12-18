. "$(dirname "$0")/common.sh"
run="${1:-}"; adapter="${2:-}"
case "$run$adapter" in *[!A-Za-z0-9._-]*) say failed "not a run or adapter name: $run $adapter"; exit 1 ;; esac
[ -z "$adapter" ] || stop_job "train-$adapter"
[ -z "$run" ] || stop_job "test-$run"
printf '{"event":"progress","progress":1}\n'
