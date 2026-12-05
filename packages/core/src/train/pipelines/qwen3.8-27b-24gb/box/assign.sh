. "$(dirname "$0")/common.sh"
slot="${1:-}"
adapter="${2:-}"
case "$slot" in ''|*[!A-Za-z0-9._-]*|.*) say failed "not a served model name: $slot"; exit 1 ;; esac
case "$adapter" in ''|*[!A-Za-z0-9._-]*|.*) say failed "not an adapter name: $adapter"; exit 1 ;; esac
[ -d "$LORA/serve-files/$adapter" ] || { say failed "the box keeps no servable copy of $adapter"; exit 1; }
ln -sfn "../serve-files/$adapter" "$LORA/serve/$slot"
say assigned "$adapter as $slot"
start_llm
