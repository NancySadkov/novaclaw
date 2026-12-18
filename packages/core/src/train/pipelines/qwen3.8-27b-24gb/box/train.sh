. "$(dirname "$0")/common.sh"
slug="$1"; adapter="$2"; epoch="$3"
case "${4:-}" in
  priming|nightly|continue|restore|bake) previous="${INIT_ADAPTER:-}"; kind="$4" ;;
  *) previous="${INIT_ADAPTER:-${4:-}}"; kind="${5:-nightly}" ;;
esac
epochs="${EPOCHS:-2}"; rank="${RANK:-16}"; lr="${LR:-1e-4}"; val="${VAL:-0.1}"
data="$TRAIN/data/$slug/$epoch"
[ -f "$data" ] || { say failed "no epoch file $data"; exit 1; }
detached "train-$adapter" "$RIG/train.sh" "$@"
stop_training
need_memory || exit 1
init=()
if [ -n "$previous" ]; then
  [ -d "$LORA/train/$previous" ] || { say failed "no trained adapter $previous on this box to continue from"; exit 1; }
  init=(--init-adapter "$LORA/train/$previous")
fi
genemap="${data%.jsonl}.genemap.json"
identity_cache="$TRAIN/state/identity-$( (echo "$BASE"; cat "$RIG/train_lora.py") | sha256sum | cut -c1-16).pt"
PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True TRITON_CACHE_DIR="$TRAIN/triton-cache" "$TRAIN/venv/bin/python" -u "$RIG/train_lora.py" \
  --base "$BASE" --data "$data" --out "$LORA/train/$adapter" \
  --epochs "$epochs" --rank "$rank" --alpha $((rank * 2)) --lr "$lr" \
  --quant "${QUANT:-nf4}" --frozen "${FROZEN:-}" --gpu-cap-gb "${GPU_GB:-0}" --max-tokens "${MAX_TOKENS:-2048}" --val "$val" --erase-identity "${ERASE_IDENTITY:-0}" --identity-cache "$identity_cache" --unlearn "${UNLEARN:-}" --outcome "${OUTCOME:-}" --outcome-weight "${OUTCOME_WEIGHT:-1}" --gene-map "$genemap" --gene-probe-lines "${GENE_PROBE_LINES:-16}" "${init[@]}" 2>&1 \
  | grep --line-buffered -E '^\{|Error|Traceback|Killed'
[ -f "$LORA/train/$adapter/adapter_model.safetensors" ] || { say failed "no adapter was saved"; exit 1; }
if [ -f "$genemap" ]; then cp "$genemap" "$LORA/train/$adapter/genemap.json"; fi
"$TRAIN/venv/bin/python" "$RIG/serve_adapter.py" "$LORA/train/$adapter" "$LORA/serve-files/$adapter" "$BASE"
