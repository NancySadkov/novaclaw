import importlib.util
import pathlib
import sys

spec = importlib.util.find_spec("vllm")
if spec is None or not spec.submodule_search_locations:
    sys.exit("vllm is not installed in this image")
target = pathlib.Path(spec.submodule_search_locations[0]) / "v1" / "worker" / "gpu" / "spec_decode" / "dflash" / "utils.py"
text = target.read_text()
edits = [
    (
        '        target_embed = getattr(target_inner, "embed_tokens", None) or getattr(\n'
        '            target_inner, "embedding", None\n'
        "        )\n",
        '        target_embed = getattr(target_inner, "embed_tokens", None) or getattr(\n'
        '            target_inner, "embedding", None\n'
        "        )\n"
        '        target_embed = getattr(target_embed, "base_layer", target_embed)\n',
    ),
    (
        "    target_lm_head = get_target_lm_head(target_model, target_language_model)\n",
        "    target_lm_head = get_target_lm_head(target_model, target_language_model)\n"
        '    target_lm_head = getattr(target_lm_head, "base_layer", target_lm_head)\n',
    ),
]
if 'getattr(target_embed, "base_layer"' in text:
    print("already patched")
    sys.exit(0)
for before, after in edits:
    if text.count(before) != 1:
        sys.exit(f"this vLLM's dflash/utils.py has changed; the LoRA patch no longer applies:\n{before}")
    text = text.replace(before, after)
target.write_text(text)
print(f"patched {target}")
