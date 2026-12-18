set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
TRAIN="$HOME/train"
RIG="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LORA="$HOME/.cache/huggingface/lora"
BASE="${BASE:-$HOME/models/Qwen3.8-27B-heretic-ara}"
RECIPE="${RECIPE:-$RIG/Qwen3.8-27B-Heretic-ARA-NVFP4-LoRA.yaml}"
PORT="${PORT:-8010}"
BASE_IMAGE="${BASE_IMAGE:-vllm-node-holo31-b12x-auto-d61b6e}"
DFLASH_IMAGE="${DFLASH_IMAGE:-$BASE_IMAGE-loradflash}"
DRAFT_MODEL="${DRAFT_MODEL:-z-lab/Qwen3.8-27B-DFlash2}"
DRAFT_REVISION="${DRAFT_REVISION:-50307d4c4cde6860d4eee73e2547cd786fe8e8a4}"
DRAFT_TOKENS="${DRAFT_TOKENS:-8}"
MOD="$HOME/.cache/huggingface/novaclaw/vllm-mod"
mkdir -p "$LORA/train" "$LORA/serve" "$TRAIN/data" "$TRAIN/state"

say() { printf '{"event":"%s","detail":"%s"}\n' "$1" "${2:-}"; }

patch_hash() { sha256sum "$RIG/lora_dflash_patch.py" | cut -c1-16; }

draft_cached() { [ -d "$HOME/.cache/huggingface/hub/models--${DRAFT_MODEL//\//--}/snapshots/$DRAFT_REVISION" ]; }

dflash_recipe() {
  local source="$1" target
  target="$TRAIN/state/$(basename "$source" .yaml)-DFlash2.yaml"
  local spec
  spec=$(printf '{"method":"dflash","model":"%s","revision":"%s","num_speculative_tokens":%s}' "$DRAFT_MODEL" "$DRAFT_REVISION" "$DRAFT_TOKENS")
  sed -e "s/^container: .*/container: $DFLASH_IMAGE/" \
    -e "s#--speculative-config '[^']*'#--speculative-config '$spec'#" "$source" >"$target"
  grep -q '"method":"dflash"' "$target" || { say failed "$source has no --speculative-config to replace"; return 1; }
  echo "$target"
}

install_mod() {
  rm -rf "$MOD.new"
  if [ "${VLLM_MOD:-1}" = "0" ] || [ ! -d "$RIG/vllm_mod/novaclaw_vllm_mod" ]; then
    rm -rf "$MOD"
    say mod "vLLM starts without NovaClaw's mod: no gene shares, no context token scores"
    return 0
  fi
  mkdir -p "$(dirname "$MOD")"
  cp -r "$RIG/vllm_mod" "$MOD.new"
  rm -rf "$MOD"
  mv "$MOD.new" "$MOD"
}

stop_llm() {
  local jobs
  jobs=$(sparkrun status 2>/dev/null | sed -n 's/.*stop: sparkrun stop \([0-9a-f]*\).*/\1/p')
  for job in $jobs; do
    say stopping "$job"
    sparkrun stop "$job" >/dev/null 2>&1 || true
  done
  for _ in $(seq 1 60); do
    if ! curl -fsS -m 2 "http://127.0.0.1:$PORT/v1/models" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  say failed "port $PORT is still answering"
  return 1
}

job_alive() {
  local name="$1" pid="${2:-}"
  [ -n "$pid" ] && [ -r "/proc/$pid/environ" ] && tr '\0' '\n' <"/proc/$pid/environ" 2>/dev/null | grep -qx "NOVACLAW_JOB=$name"
}

job_pid() { cat "$TRAIN/jobs/$1/pid" 2>/dev/null || true; }

detached() {
  [ -z "${NOVACLAW_JOB:-}" ] || return 0
  local name="$1" dir pid status
  shift
  case "$name" in ''|*[!A-Za-z0-9._-]*|.*) say failed "not a job name: $name"; exit 1 ;; esac
  dir="$TRAIN/jobs/$name"
  mkdir -p "$TRAIN/jobs"
  find "$TRAIN/jobs" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} + 2>/dev/null || true
  if mkdir "$dir" 2>/dev/null; then
    NOVACLAW_JOB="$name" NOVACLAW_JOB_DIR="$dir" setsid bash -c 'bash "$@"; echo $? >"$NOVACLAW_JOB_DIR/status.part"; mv "$NOVACLAW_JOB_DIR/status.part" "$NOVACLAW_JOB_DIR/status"' job "$@" </dev/null >"$dir/out" 2>&1 &
    pid=$!
    echo "$pid" >"$dir/pid"
    tail -n +1 -F --pid="$pid" "$dir/out" 2>/dev/null || true
  else
    for _ in 1 2 3 4 5; do [ -s "$dir/pid" ] && break; sleep 1; done
    pid=$(job_pid "$name")
    say attached "$name was already started on this box; following it"
    if job_alive "$name" "$pid"; then tail -n 3 -F --pid="$pid" "$dir/out" 2>/dev/null || true; else tail -n 3 "$dir/out" 2>/dev/null || true; fi
    [ -f "$dir/status" ] && [ "$(cat "$dir/status")" != 0 ] && { grep -E '"event": ?"failed"' "$dir/out" | tail -n 1 || true; }
  fi
  if [ -f "$dir/status" ]; then
    status=$(cat "$dir/status")
  else
    say failed "the box job $name stopped before it finished: the GPU box restarted, or the job was stopped"
    status=1
  fi
  exit "$status"
}

stop_job() {
  local name="$1" pid
  pid=$(job_pid "$name")
  job_alive "$name" "$pid" || return 0
  say stopping-job "$name"
  kill -TERM -- "-$pid" 2>/dev/null || true
  for _ in $(seq 1 30); do
    job_alive "$name" "$pid" || return 0
    sleep 1
  done
  kill -KILL -- "-$pid" 2>/dev/null || true
}

stop_training() {
  local pids
  pids=$(pgrep -f "train_lora.py --base" | grep -vx "$$" || true)
  [ -z "$pids" ] && return 0
  say stopping-training "$pids"
  kill $pids 2>/dev/null || true
  for _ in $(seq 1 30); do
    pgrep -f "train_lora.py --base" >/dev/null || return 0
    sleep 2
  done
  kill -9 $(pgrep -f "train_lora.py --base") 2>/dev/null || true
}

release_comfyui() {
  local url="${COMFYUI_URL:-http://127.0.0.1:8188}" code
  [ "$url" = "none" ] && return 0
  code=$(curl -s -m 10 -X POST -H 'content-type: application/json' -d '{"unload_models":true,"free_memory":true}' -o /dev/null -w '%{http_code}' "$url/free" 2>/dev/null || true)
  [ "$code" = "200" ] && say released "ComfyUI at $url unloaded its models; it loads them again on its next job"
  return 0
}

gpu_tenants() {
  nvidia-smi --query-compute-apps=pid,used_memory --format=csv,noheader 2>/dev/null | while IFS=, read -r pid used; do
    pid=$(echo "$pid" | tr -d ' ')
    used=$(echo "$used" | tr -d ' ')
    case "$pid" in ''|*[!0-9]*) continue ;; esac
    [ "$used" = "0" ] && continue
    echo "$pid holds $used running $(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | cut -c1-70)"
  done
}

llm_held_gb() {
  nvidia-smi --query-compute-apps=pid,used_memory --format=csv,noheader,nounits 2>/dev/null | while IFS=, read -r pid used; do
    pid=$(echo "$pid" | tr -d ' ')
    case "$pid" in ''|*[!0-9]*) continue ;; esac
    tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | grep -qi "vllm" && echo "$used"
  done | awk '{total += $1} END {print int(total / 1024)}'
}

need_memory() {
  local want="${1:-${MEMORY_GB:-56}}" freed="${2:-0}" available free_now tenants
  want=$(python3 -c "import math; print(math.ceil(float('$want')))")
  free_now=$(awk '/^MemAvailable:/{print int($2/1024/1024)}' /proc/meminfo)
  available=$((free_now + freed))
  [ "$available" -ge "$want" ] && return 0
  tenants=$(gpu_tenants)
  if [ "$freed" -gt 0 ]; then
    say failed "only ${available} GB is available once the running model server stops (${free_now} GB now, ${freed} GB held by it) and this step wants ${want} GB; loading anyway dies with out of memory minutes later"
  else
    say failed "only ${available} GB is available and this step wants ${want} GB; loading anyway dies with out of memory minutes later"
  fi
  if [ -n "$tenants" ]; then
    echo "$tenants" | while read -r line; do say tenant "$line"; done
  else
    say tenant "nothing holds the GPU; the box is short of plain memory"
  fi
  return 1
}

serve_list() {
  local list="" link
  for link in "$LORA/serve"/*; do
    [ -L "$link" ] || continue
    list="$list $(basename "$link")=/cache/huggingface/lora/serve/$(basename "$link")"
  done
  echo "${list# }"
}

served_rank() {
  python3 - "$LORA/serve" <<'PY'
import json, os, sys
folder = sys.argv[1]
ranks = [16]
for name in os.listdir(folder):
    config = os.path.join(folder, name, "adapter_config.json")
    if os.path.exists(config):
        ranks.append(int(json.load(open(config))["r"]))
print(next(allowed for allowed in (1, 8, 16, 32, 64, 128, 256, 320, 512) if allowed >= max(ranks)))
PY
}

start_llm() {
  local modules rank
  modules=$(serve_list)
  rank=$(served_rank)
  local sizing=()
  local serve_gb="${SERVE_GB:-}"
  if [ -z "$serve_gb" ] && [ -n "${CONTEXT:-}" ]; then
    local graph_gb=0
    [ "${EAGER:-0}" = "1" ] || graph_gb="${GRAPH_GB:-8}"
    [ "${SPECULATION:-mtp}" = "dflash2" ] && graph_gb=$(python3 -c "print($graph_gb + ${DRAFT_GB:-4})")
    [ "${VISION:-1}" = "1" ] && graph_gb=$(python3 -c "print($graph_gb + ${VISION_GB:-2})")
    serve_gb=$(python3 -c "print(round(${WEIGHTS_GB:-21.5} + ${graph_gb} + ${CONTEXT} * ${KV_BYTES_PER_TOKEN:-56500} * 1.1 / 2**30 + 0.5, 2))")
  fi
  [ -n "$serve_gb" ] || serve_gb="${GPU_GB:-}"
  if [ -n "$serve_gb" ]; then
    local total
    total=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | head -1)
    case "$total" in ''|*[!0-9]*) total=$(free -m | awk '/^Mem:/{print $2}') ;; esac
    say sizing "${serve_gb} GB for ${CONTEXT:-default} tokens of context"
    sizing+=(--gpu-mem "$(python3 -c "print(round($serve_gb * 1024 / $total, 4))")")
  fi
  if [ -n "${CONTEXT:-}" ]; then sizing+=(--max-model-len "$CONTEXT"); fi
  if [ -n "$serve_gb" ]; then need_memory "$serve_gb" "$(llm_held_gb)" || return 1; fi
  stop_training
  sizing+=(-o "max_num_seqs=${SEQS:-1}" -o "max_num_batched_tokens=${BATCH:-1024}")
  local capture="${GRAPH:-8}"
  [ "${SPECULATION:-mtp}" = "dflash2" ] && [ "$capture" -le "$DRAFT_TOKENS" ] && capture=$(( (DRAFT_TOKENS + 1 + 7) / 8 * 8 ))
  local extra="--max-cudagraph-capture-size $capture"
  [ "${EAGER:-0}" = "1" ] && extra="--enforce-eager"
  [ "${VISION:-1}" = "1" ] || extra="$extra --language-model-only"
  local base_recipe="${BASE_RECIPE:-$RIG/Qwen3.8-27B-Heretic-ARA-NVFP4-Base.yaml}" lora_recipe="$RECIPE"
  if [ "${SPECULATION:-mtp}" = "dflash2" ]; then
    docker image inspect "$DFLASH_IMAGE" >/dev/null 2>&1 || bash "$RIG/image.sh" >/dev/null || { say failed "no $DFLASH_IMAGE; run install"; return 1; }
    draft_cached || { say failed "the DFlash2 draft $DRAFT_MODEL@$DRAFT_REVISION is not downloaded on this box"; return 1; }
    base_recipe=$(dflash_recipe "$base_recipe") || return 1
    lora_recipe=$(dflash_recipe "$lora_recipe") || return 1
    say speculation "DFlash2, $DRAFT_TOKENS draft tokens"
  fi
  stop_llm
  install_mod
  if [ -z "$modules" ]; then
    say serving "base model without adapters ${sizing[*]}"
    sparkrun run "$base_recipe" --no-follow "${sizing[@]}" -o "extra_args=$extra" >"$TRAIN/state/serve.log" 2>&1
  else
    say serving "$modules ${sizing[*]}"
    sparkrun run "$lora_recipe" --no-follow "${sizing[@]}" -o "lora_modules=$modules" -o "max_lora_rank=$rank" -o "max_loras=1" -o "extra_args=$extra" >"$TRAIN/state/serve.log" 2>&1
  fi
  local container
  for _ in $(seq 1 360); do
    if curl -fsS -m 3 "http://127.0.0.1:$PORT/v1/models" >/dev/null 2>&1; then say ready; return 0; fi
    container=$(docker ps -q --filter "publish=$PORT" | head -1)
    [ -n "$container" ] || container=$(docker ps -q --filter ancestor="$BASE_IMAGE" | head -1)
    [ -n "$container" ] || container=$(docker ps -q --filter ancestor="$DFLASH_IMAGE" | head -1)
    if [ -n "$container" ] && docker exec "$container" grep -qE "Engine core initialization failed|CUDA out of memory" /tmp/sparkrun_serve.log 2>/dev/null; then
      docker exec "$container" grep -E "ValueError|OutOfMemory|KV cache memory|RuntimeError|device-side assert" /tmp/sparkrun_serve.log 2>/dev/null | tail -3 | sed 's/"/'"'"'/g' | while read -r line; do say engine "$line"; done
      say failed "the server failed to start"
      return 1
    fi
    sleep 5
  done
  say failed "the server did not come up in 30 minutes"
  return 1
}
