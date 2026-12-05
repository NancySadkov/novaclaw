. "$(dirname "$0")/common.sh"
adapter="${1:-}"
case "$adapter" in ''|*[!A-Za-z0-9._-]*|.*) say failed "not an adapter name: $adapter"; exit 1 ;; esac
if [ -e "$LORA/train/$adapter" ] || [ -e "$LORA/serve-files/$adapter" ]; then
  say failed "the box already keeps an adapter named $adapter"
  exit 1
fi
mkdir -p "$LORA/train" "$LORA/serve-files"
stage=$(mktemp -d "$LORA/.unpack-XXXXXX")
trap 'rm -rf "$stage"' EXIT
cat >"$stage/archive.tar" || { say failed "the archive did not arrive"; exit 1; }
listing=$(tar -tf "$stage/archive.tar" 2>/dev/null) || { say failed "this is not an adapter archive (tar could not read it)"; exit 1; }
source=""
while IFS= read -r entry; do
  [ -z "$entry" ] && continue
  case "$entry" in
    /*|*..*) say failed "the archive holds an unsafe path: $entry"; exit 1 ;;
    train/*|serve-files/*) ;;
    *) say failed "the archive holds $entry, outside an adapter's train/ and serve-files/ folders"; exit 1 ;;
  esac
  name=$(printf '%s' "$entry" | cut -d/ -f2)
  [ -z "$name" ] && continue
  case "$name" in *[!A-Za-z0-9._-]*|.*) say failed "the archive names an adapter $name, which is not a safe name"; exit 1 ;; esac
  [ -z "$source" ] && source="$name"
  [ "$name" = "$source" ] || { say failed "the archive holds more than one adapter ($source and $name)"; exit 1; }
done <<EOF
$listing
EOF
[ -n "$source" ] || { say failed "the archive holds no adapter"; exit 1; }
mkdir -p "$stage/out"
tar -xf "$stage/archive.tar" -C "$stage/out" --no-same-owner || { say failed "the archive could not be unpacked"; exit 1; }
[ -d "$stage/out/serve-files/$source" ] || { say failed "the archive has no servable copy (serve-files/$source)"; exit 1; }
[ -f "$stage/out/serve-files/$source/adapter_config.json" ] || { say failed "serve-files/$source has no adapter_config.json"; exit 1; }
mv "$stage/out/serve-files/$source" "$LORA/serve-files/$adapter"
[ -d "$stage/out/train/$source" ] && mv "$stage/out/train/$source" "$LORA/train/$adapter"
mb=$(du -sm "$LORA/serve-files/$adapter" | cut -f1)
say unpacked "$source as $adapter, $mb MB"
