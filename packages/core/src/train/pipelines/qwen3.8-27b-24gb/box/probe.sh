. "$(dirname "$0")/common.sh"
slug="$1"; adapter="$2"; epoch="$3"
data="$TRAIN/data/$slug/$epoch"
genemap="${data%.jsonl}.genemap.json"
[ -f "$data" ] || { say failed "no epoch file $data"; exit 1; }
[ -f "$genemap" ] || { say failed "no gene map beside $data, so there is nothing to tell this adapter's genes apart by"; exit 1; }
[ -f "$LORA/train/$adapter/adapter_model.safetensors" ] || { say failed "no trained adapter $adapter on this box"; exit 1; }
[ -z "$(pgrep -f "train_lora.py --base" | grep -vx "$$" || true)" ] || { say failed "a training is running on this box"; exit 1; }
need_memory "${MEMORY_GB:-30}" || exit 1
PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True TRITON_CACHE_DIR="$TRAIN/triton-cache" "$TRAIN/venv/bin/python" -u "$RIG/train_lora.py" \
  --base "$BASE" --data "$data" --out "$LORA/train/$adapter" --quant "${QUANT:-nf4}" --gpu-cap-gb "${GPU_GB:-24}" \
  --max-tokens "${MAX_TOKENS:-2048}" --outcome "${OUTCOME:-}" --gene-map "$genemap" --gene-probe-lines "${GENE_PROBE_LINES:-16}" --probe-only 2>&1 \
  | grep --line-buffered -E '^\{|Error|Traceback|Killed'
[ -f "$LORA/train/$adapter/geneprobe.safetensors" ] || { say failed "no gene probe was made"; exit 1; }
if [ -d "$LORA/serve-files/$adapter" ]; then
  cp "$LORA/train/$adapter/geneprobe.safetensors" "$LORA/serve-files/$adapter/geneprobe.safetensors.new"
  mv "$LORA/serve-files/$adapter/geneprobe.safetensors.new" "$LORA/serve-files/$adapter/geneprobe.safetensors"
  cp "$LORA/train/$adapter/geneprobe.json" "$LORA/serve-files/$adapter/geneprobe.json"
  say probed "the model server picks the new gene probe of $adapter up within a minute, without a restart"
fi
