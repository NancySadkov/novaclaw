. "$(dirname "$0")/common.sh"
adapter="${1:-}"
case "$adapter" in ''|*[!A-Za-z0-9._-]*|.*) echo "not an adapter name: $adapter" >&2; exit 1 ;; esac
cd "$LORA"
parts=()
[ -d "train/$adapter" ] && parts+=("train/$adapter")
[ -d "serve-files/$adapter" ] && parts+=("serve-files/$adapter")
[ "${#parts[@]}" -gt 0 ] || { echo "the box has no adapter $adapter" >&2; exit 1; }
tar -cf - "${parts[@]}"
