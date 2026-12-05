. "$(dirname "$0")/common.sh"
slug="$1"; adapter="$2"
[ -d "$LORA/serve-files/$adapter" ] || { say failed "no served copy of $adapter"; exit 1; }
ln -sfn "../serve-files/$adapter" "$LORA/serve/$slug"
start_llm
