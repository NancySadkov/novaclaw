. "$(dirname "$0")/common.sh"
adapter="${1:-}"
case "$adapter" in ''|*[!A-Za-z0-9._-]*|.*) say failed "not an adapter name: $adapter"; exit 1 ;; esac
[ -d "$LORA/serve-files/$adapter" ] || [ -d "$LORA/train/$adapter" ] || { say failed "the box has no adapter $adapter"; exit 1; }
unserved=""
for link in "$LORA/serve"/*; do
  [ -L "$link" ] || continue
  if [ "$(basename "$(readlink "$link")")" = "$adapter" ]; then
    rm -f "$link"
    unserved="$unserved $(basename "$link")"
  fi
done
rm -rf "${LORA:?}/serve-files/$adapter" "${LORA:?}/train/$adapter"
say deleted "$adapter"
if [ -n "$unserved" ]; then
  say unserved "${unserved# }"
  if curl -fsS -m 3 "http://127.0.0.1:$PORT/v1/models" >/dev/null 2>&1; then start_llm; fi
fi
