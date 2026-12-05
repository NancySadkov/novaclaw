. "$(dirname "$0")/common.sh"
slug="$1"; previous="${2:-}"
if [ -n "$previous" ] && [ -d "$LORA/serve-files/$previous" ]; then
  ln -sfn "../serve-files/$previous" "$LORA/serve/$slug"
else
  rm -f "$LORA/serve/$slug"
fi
start_llm
