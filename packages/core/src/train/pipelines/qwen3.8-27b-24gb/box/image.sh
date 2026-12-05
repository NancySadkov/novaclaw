. "$(dirname "$0")/common.sh"
if [ "${SPECULATION:-mtp}" != "dflash2" ]; then
  say image "serving with MTP needs no extra image"
  exit 0
fi
if docker image inspect "$DFLASH_IMAGE" >/dev/null 2>&1 \
  && [ "$(docker image inspect -f '{{index .Config.Labels "novaclaw.patch"}}' "$DFLASH_IMAGE" 2>/dev/null)" = "$(patch_hash)" ]; then
  say image "$DFLASH_IMAGE is up to date"
  exit 0
fi
docker image inspect "$BASE_IMAGE" >/dev/null 2>&1 || { say failed "the serving image $BASE_IMAGE is not on this box"; exit 1; }
work=$(mktemp -d)
cp "$RIG/lora_dflash_patch.py" "$work/"
printf 'FROM %s\nCOPY lora_dflash_patch.py /tmp/lora_dflash_patch.py\nRUN python3 /tmp/lora_dflash_patch.py && rm /tmp/lora_dflash_patch.py\nLABEL novaclaw.patch=%s\n' "$BASE_IMAGE" "$(patch_hash)" >"$work/Dockerfile"
if docker build -q -t "$DFLASH_IMAGE" "$work" >/dev/null; then
  rm -rf "$work"
  say image "built $DFLASH_IMAGE"
else
  rm -rf "$work"
  say failed "building $DFLASH_IMAGE failed"
  exit 1
fi
