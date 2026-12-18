import json
import os
import shutil
import sys

from safetensors.torch import load_file, save_file

TRAINED = "base_model.model.model."
SERVED = "base_model.model.model.language_model."
OUTSIDE = ("visual", "mtp", "lm_head")
LORA_SUFFIXES = (".lora_A.weight", ".lora_B.weight")


class BadAdapter(ValueError):
    pass


def served_name(name):
    if name.startswith(SERVED):
        return name
    if not name.startswith(TRAINED):
        raise BadAdapter(f"{name!r} names no decoder weight, so it has no served address")
    return SERVED + name[len(TRAINED):]


def checked(tensors):
    outside = [name for name in tensors if any(part in name for part in OUTSIDE)]
    if outside:
        raise BadAdapter(f"{len(outside)} weights reach outside the decoder, starting {outside[:3]}")
    wrong = [name for name in tensors if not name.endswith(LORA_SUFFIXES)]
    if wrong:
        raise BadAdapter(f"{len(wrong)} weights are not a LoRA A/B pair, starting {wrong[:3]}")
    return {served_name(name): tensor for name, tensor in tensors.items()}


IDENTITY_EDIT = "identity-edit.pt"
RESIDUAL_WRITERS = ("self_attn.o_proj", "linear_attn.out_proj", "mlp.down_proj")
BASE_PREFIX = "model.language_model."


def base_weights(base):
    import torch
    from safetensors import safe_open

    with open(os.path.join(base, "model.safetensors.index.json"), encoding="utf-8") as file:
        shards = json.load(file)["weight_map"]

    def weight(module):
        name = f"{BASE_PREFIX}{module}.weight"
        if name not in shards:
            raise BadAdapter(f"the base weights at {base} have no {name}")
        with safe_open(os.path.join(base, shards[name]), framework="pt") as shard:
            return shard.get_tensor(name).to(torch.float32)

    return weight


def erased(renamed, config, edit, weight):
    import torch

    rank = config["r"]
    scale = config["lora_alpha"] / (rank ** 0.5 if config.get("use_rslora") else rank)
    direction = edit["direction"].to(torch.float32)
    direction = direction / direction.norm()
    strength = float(edit["strength"])
    modules = sorted({name[: -len(".lora_A.weight")] for name in renamed if name.endswith(".lora_A.weight")})
    out, edited = {}, 0
    for module in modules:
        down, up = renamed[f"{module}.lora_A.weight"].to(torch.float32), renamed[f"{module}.lora_B.weight"].to(torch.float32)
        if down.shape[0] != rank or up.shape[1] != rank:
            raise BadAdapter(f"{module} has rank {down.shape[0]}, not the configured {rank}")
        local = module[len(SERVED):]
        extra_down = torch.zeros(1, down.shape[1])
        extra_up = torch.zeros(up.shape[0], 1)
        if local.endswith(RESIDUAL_WRITERS):
            if up.shape[0] != direction.shape[0]:
                raise BadAdapter(f"{module} writes {up.shape[0]} values, but the identity direction has {direction.shape[0]}")
            written = weight(local).T @ direction + scale * down.T @ (up.T @ direction)
            extra_down = written.unsqueeze(0)
            extra_up = (-strength * direction).unsqueeze(1)
            edited += 1
        out[f"{module}.lora_A.weight"] = torch.cat([down, extra_down]).to(torch.bfloat16)
        out[f"{module}.lora_B.weight"] = torch.cat([scale * up, extra_up], dim=1).to(torch.bfloat16)
    if edited == 0:
        raise BadAdapter("the identity edit found no layer that writes to the residual stream")
    return out, {**config, "r": rank + 1, "lora_alpha": rank + 1, "use_rslora": False}, edited


def main():
    source, target = sys.argv[1], sys.argv[2]
    base = sys.argv[3] if len(sys.argv) > 3 else ""
    tensors = load_file(os.path.join(source, "adapter_model.safetensors"))
    renamed = checked(tensors)
    if len(renamed) != len(tensors):
        raise BadAdapter(f"renaming collapsed {len(tensors)} weights into {len(renamed)}")
    with open(os.path.join(source, "adapter_config.json"), encoding="utf-8") as file:
        config = json.load(file)
    edit_file = os.path.join(source, IDENTITY_EDIT)
    edited = 0
    if os.path.exists(edit_file):
        import torch

        if not base:
            raise BadAdapter("the adapter carries an identity edit, but no base weights were named to fold it against")
        renamed, config, edited = erased(renamed, config, torch.load(edit_file), base_weights(base))
    os.makedirs(target, exist_ok=True)
    save_file({name: tensor.contiguous() for name, tensor in renamed.items()}, os.path.join(target, "adapter_model.safetensors"))
    config["base_model_name_or_path"] = "lyf/Qwen3.8-27B-Heretic-ARA-NVFP4-MTP-VL"
    with open(os.path.join(target, "adapter_config.json"), "w", encoding="utf-8") as file:
        json.dump(config, file, indent=2)
    for extra in ("tokenizer_config.json", "tokenizer.json", "chat_template.jinja", "genemap.json", "geneprobe.json", "geneprobe.safetensors"):
        if os.path.exists(os.path.join(source, extra)):
            shutil.copy(os.path.join(source, extra), os.path.join(target, extra))
    print(json.dumps({"event": "served-copy", "tensors": len(renamed), "prefix": SERVED, "rank": config["r"], "identity_erased_in": edited,
                      "layers": len({name.split(".layers.")[1].split(".")[0] for name in renamed if ".layers." in name})}))


if __name__ == "__main__":
    main()
