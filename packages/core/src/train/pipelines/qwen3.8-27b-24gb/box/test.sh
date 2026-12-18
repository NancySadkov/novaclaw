. "$(dirname "$0")/common.sh"

model="${TEST_MODEL:?TEST_MODEL names the served model to test}"
target="${TEST_TARGET:-$model}"
[ -z "${RUN_ID:-}" ] || detached "test-$RUN_ID" "$RIG/test.sh"
runner="$TRAIN/swebench/run.sh"

if ! docker run --rm --platform linux/amd64 alpine:3.20 true >/dev/null 2>&1; then
  say failed "this box cannot run x86-64 containers, and SWE-bench Pro images are x86-64 only; register emulation once with: docker run --privileged --rm tonistiigi/binfmt --install amd64"
  exit 1
fi
if [ ! -x "$runner" ]; then
  say failed "the SWE-bench Pro runner is not installed at $runner"
  exit 1
fi
printf '{"event":"progress","progress":0}\n'
exec "$runner" "$model" "$target"
