. "$(dirname "$0")/common.sh"
missing=""
[ -x "$TRAIN/venv/bin/python" ] || missing="$missing training-venv($TRAIN/venv)"
[ -d "$BASE" ] || missing="$missing base-model($BASE)"
command -v sparkrun >/dev/null 2>&1 || missing="$missing sparkrun"
command -v docker >/dev/null 2>&1 || missing="$missing docker"
[ -f "$RIG/train_lora.py" ] || missing="$missing pipeline-files($RIG)"
if [ -x "$TRAIN/venv/bin/python" ] && ! "$TRAIN/venv/bin/python" -c "import torch, peft, transformers, bitsandbytes" >/dev/null 2>&1; then
  missing="$missing python-packages(torch,peft,transformers,bitsandbytes)"
fi
if [ "${SPECULATION:-mtp}" = "dflash2" ]; then
  docker image inspect "$DFLASH_IMAGE" >/dev/null 2>&1 || missing="$missing dflash2-image($DFLASH_IMAGE; run install)"
  draft_cached || missing="$missing dflash2-draft($DRAFT_MODEL@$DRAFT_REVISION)"
fi
served=$(curl -fsS -m 3 "http://127.0.0.1:$PORT/v1/models" 2>/dev/null | python3 -c 'import json,sys; print(" ".join(m["id"] for m in json.load(sys.stdin)["data"]))' 2>/dev/null || true)
memory=$(free -g | awk '/^Mem:/{print $7}')
if [ -n "$served" ]; then say serving "$served"; else say stopped "nothing answers on port $PORT"; fi
say memory "${memory} GB available"
if [ -n "$missing" ]; then say failed "missing:$missing"; exit 1; fi
say ready "the box can train"
