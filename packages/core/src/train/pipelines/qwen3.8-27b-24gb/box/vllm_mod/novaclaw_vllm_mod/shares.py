import json
import os
import time

FORMAT = "novaclaw.geneprobe/1"
FEATURE = "lm_head_input"
PROBE_WEIGHTS = "geneprobe.safetensors"
PROBE_FACTS = "geneprobe.json"
TOP_GENES = 8
FP8_MAX = 255
NO_GENE = -(2**30)
RECHECK_SECONDS = 30
REQUEST_FLAG = "gene_statistics"

FACTS = {}
WEIGHTS = {}


def gene_id(index):
    return -1 - index


def gene_index(token_id):
    return -1 - token_id


def fresh(cache, folder, file):
    now = time.monotonic()
    kept = cache.get(folder)
    if kept is not None and now - kept["checked"] < RECHECK_SECONDS:
        return kept, False
    path = os.path.join(folder, file)
    try:
        stamp = os.stat(path).st_mtime_ns
    except OSError:
        stamp = None
    if kept is not None and kept["stamp"] == stamp:
        kept["checked"] = now
        return kept, False
    kept = {"checked": now, "stamp": stamp, "value": None}
    cache[folder] = kept
    return kept, stamp is not None


def gene_names(folder):
    if not folder:
        return None
    kept, changed = fresh(FACTS, folder, PROBE_FACTS)
    if changed:
        with open(os.path.join(folder, PROBE_FACTS), encoding="utf-8") as file:
            facts = json.load(file)
        usable = facts.get("format") == FORMAT and facts.get("feature") == FEATURE and isinstance(facts.get("genes"), list)
        kept["value"] = [str(name) for name in facts["genes"]] if usable else None
    return kept["value"]


def probe(folder, device, width):
    if not folder:
        return None
    kept, changed = fresh(WEIGHTS, folder, PROBE_WEIGHTS)
    if changed:
        import torch
        from safetensors.torch import load_file

        names = gene_names(folder)
        tensors = load_file(os.path.join(folder, PROBE_WEIGHTS))
        weight = tensors["weight"].to(device=device, dtype=torch.float32)
        bias = tensors["bias"].to(device=device, dtype=torch.float32)
        fits = names is not None and weight.dim() == 2 and weight.shape[0] == len(names) == bias.shape[0]
        kept["value"] = (weight, bias) if fits else None
        if not fits:
            kept["stamp"] = None
            FACTS.pop(folder, None)
    found = kept["value"]
    if found is None or found[0].shape[1] != width:
        return None
    return found


def shares_of(hidden, weight, bias):
    import torch

    scores = hidden.to(torch.float32) @ weight.T + bias
    return torch.softmax(scores, dim=-1)


def gene_columns(hidden, weight, bias, top=TOP_GENES):
    import torch

    shares = shares_of(hidden, weight, bias)
    values, indices = torch.topk(shares, min(top, shares.shape[-1]), dim=-1)
    return gene_id(indices), values


def speculative_rows(starts, per_request, limit):
    import torch

    offsets = torch.arange(per_request, device=starts.device, dtype=starts.dtype)
    return (starts.unsqueeze(1) + offsets.unsqueeze(0)).flatten().clamp(max=limit - 1)


def split_columns(token_ids, logprobs):
    count = int((token_ids[0] < 0).sum()) if len(token_ids) else 0
    if count == 0:
        return token_ids, logprobs, None
    kept = token_ids.shape[1] - count
    genes = [
        [(gene_index(int(token)), float(share)) for token, share in zip(ids, values) if int(token) != NO_GENE]
        for ids, values in zip(token_ids[:, kept:], logprobs[:, kept:])
    ]
    return token_ids[:, :kept], logprobs[:, :kept], genes


def pairs(genes, names):
    found = []
    for index, share in genes:
        fp8 = max(0, min(FP8_MAX, round(share * FP8_MAX)))
        if fp8 > 0 and 0 <= index < len(names):
            found.append([names[index], fp8])
    found.sort(key=lambda pair: -pair[1])
    return found


def first_computed(ranks):
    for index, rank in enumerate(ranks):
        if rank > 0:
            return index
    return len(ranks)
