. "$(dirname "$0")/common.sh"
for dir in "$LORA/serve-files"/*/; do
  [ -d "$dir" ] || continue
  name=$(basename "$dir")
  served=""
  for link in "$LORA/serve"/*; do
    [ -L "$link" ] || continue
    [ "$(basename "$(readlink "$link")")" = "$name" ] && served=$(basename "$link")
  done
  trained=$(stat -c %Y "$dir")
  mb=0
  for part in "$dir" "$LORA/train/$name"; do
    [ -d "$part" ] && mb=$((mb + $(du -sm "$part" | cut -f1)))
  done
  printf '{"event":"adapter","name":"%s","served":"%s","trained":%s,"mb":%s}\n' "$name" "$served" "$trained" "$mb"
done
