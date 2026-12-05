. "$(dirname "$0")/common.sh"
release_comfyui
stop_llm
printf '{"event":"progress","progress":1}\n'
