import argparse
import base64
import hashlib
import json
import math
import os
import random
import re
import shutil
import sys
import time

import torch
import torch.utils.checkpoint
from peft import LoraConfig, PeftModel, get_peft_model
from peft.tuners.lora import LoraLayer
from transformers import AutoModelForCausalLM, AutoTokenizer

import geneprobe_base


def say(kind, **fields):
    print(json.dumps({"event": kind, "at": round(time.time(), 1), **fields}), flush=True)


def examples(path):
    with open(path, encoding="utf-8") as file:
        return [json.loads(line) for line in file if line.strip()]


RESULT_CALL = r"~result(?:[^~`]|`[^`]*`)*~"


class TemplateMismatch(ValueError):
    pass


def rendered(tokenizer, messages, tools, thinking, generation):
    extra = {"tools": tools} if tools else {}
    return tokenizer.apply_chat_template(
        messages, tokenize=False, add_generation_prompt=generation, enable_thinking=thinking, **extra
    )


class Unlearning:
    def __init__(self, tokenizer, phrases):
        self.phrases = [phrase for phrase in dict.fromkeys(phrase.strip() for phrase in phrases) if phrase]
        self.patterns = [re.compile(r"(?<!\w)" + re.escape(phrase)) for phrase in self.phrases]
        self.end = end_token(tokenizer)
        self.openers = openers_of(tokenizer, self.phrases, self.end)
        self.found = {phrase: 0 for phrase in self.phrases}

    def spans(self, piece):
        found = []
        for phrase, pattern in zip(self.phrases, self.patterns):
            for match in pattern.finditer(piece):
                self.found[phrase] += 1
                found.append(match.span())
        return found


def decoded(text):
    return base64.urlsafe_b64decode((text + "=" * (-len(text) % 4)).encode()).decode("utf-8")


def harness_written(outcome):
    if not outcome:
        raise ValueError("no OUTCOME pattern was passed, so NovaClaw's own words could not be kept out of training; install the training pipeline again from its template")
    sent = json.loads(decoded(outcome))
    return re.compile(RESULT_CALL + "|" + sent["pattern"]), re.compile(sent["pattern"]), sent["words"]


def end_token(tokenizer):
    end = tokenizer.convert_tokens_to_ids("<|im_end|>")
    return tokenizer.eos_token_id if not isinstance(end, int) or end == tokenizer.unk_token_id else end


def openers_of(tokenizer, phrases, end):
    return sorted({
        first
        for phrase in phrases
        for variant in (phrase, " " + phrase)
        if (encoded := tokenizer(variant, add_special_tokens=False)["input_ids"])
        and (first := encoded[0]) != end
        and tokenizer.decode([first]).strip()
    })


class OutcomeLesson:
    def __init__(self, tokenizer, words, outcome):
        self.tokenizer = tokenizer
        self.outcome = outcome
        self.openers = openers_of(tokenizer, words, end_token(tokenizer))
        self.found = 0

    def blank(self, token):
        return not self.tokenizer.decode([token]).strip()

    def positions(self, piece, piece_ids, offsets):
        found = set()

        def shun_at(index):
            found.update((index, opener) for opener in self.openers if opener != piece_ids[index])

        for match in self.outcome.finditer(piece):
            start, end = match.span()
            self.found += 1
            inside = next((index for index, (left, right) in enumerate(offsets) if left < end and right > start), None)
            if inside is not None:
                found.update((inside, opener) for opener in self.openers)
            after = next((index for index, (left, _) in enumerate(offsets) if left >= end), None)
            if after is None:
                continue
            shun_at(after)
            if self.blank(piece_ids[after]) and after + 1 < len(piece_ids):
                shun_at(after + 1)
        return sorted(found)


def tokenized(tokenizer, conversation, max_tokens, written, unlearning=None, lesson=None):
    system = conversation.get("system")
    messages = ([{"role": "system", "content": system}] if system else []) + conversation["messages"]
    tools = conversation.get("tools")
    thinking = any(message.get("reasoning_content") for message in messages if message["role"] == "assistant")
    ids, labels, avoid, shun, text = [], [], [], [], ""
    ends = []

    def overlaps(spans, start, end):
        return any(start < end_span and end > start_span for start_span, end_span in spans)

    def add(piece, learned):
        encoded = tokenizer(piece, add_special_tokens=False, return_offsets_mapping=True)
        piece_ids = encoded["input_ids"]
        offset = len(ids)
        ids.extend(piece_ids)
        if not learned:
            labels.extend([-100] * len(piece_ids))
            return
        given = [match.span() for match in written.finditer(piece)]
        avoided = [] if unlearning is None else unlearning.spans(piece)
        for index, (token, (start, end)) in enumerate(zip(piece_ids, encoded["offset_mapping"])):
            if overlaps(avoided, start, end):
                labels.append(-100)
                avoid.append((offset + index, token))
            else:
                labels.append(-100 if overlaps(given, start, end) else token)
        if lesson is not None:
            shun.extend((offset + index, token) for index, token in lesson.positions(piece, piece_ids, encoded["offset_mapping"]))
        if unlearning is not None and unlearning.openers:
            closing = [offset + index for index, token in enumerate(piece_ids) if token == unlearning.end]
            if closing:
                avoid.extend((closing[-1], opener) for opener in unlearning.openers)

    for index, message in enumerate(messages):
        if message["role"] != "assistant" or message.get("learn") is False:
            continue
        prompt = rendered(tokenizer, messages[:index], tools, thinking, True)
        full = rendered(tokenizer, messages[: index + 1], tools, thinking, False)
        if not prompt.startswith(text) or not full.startswith(prompt):
            raise TemplateMismatch(f"the chat template does not extend its own prompt at message {index}")
        add(prompt[len(text):], False)
        add(full[len(prompt):], True)
        ends.append(len(ids))
        text = full
    if len(ids) <= max_tokens:
        return ids, labels, avoid, shun, False
    fitting = [end for end in ends if end <= max_tokens]
    if not fitting:
        return None
    cut = fitting[-1]
    return ids[:cut], labels[:cut], [entry for entry in avoid if entry[0] < cut], [entry for entry in shun if entry[0] < cut], True


DECODER_LINEAR = re.compile(r"(?:^|\.)layers\.(\d+)\.(\w+)\.(\w+)$")


class UncoveredLayers(ValueError):
    pass


def decoder_linears(model, skip):
    found = {}
    for name, module in model.named_modules():
        if not isinstance(module, torch.nn.Linear) or "visual" in name or "mtp" in name:
            continue
        match = DECODER_LINEAR.search(name)
        if match is None or match.group(2) in skip or match.group(3) in skip:
            continue
        found[name] = (int(match.group(1)), match.group(2), match.group(3))
    return found


def uncovered(model, skip):
    adapted = {
        (int(match.group(1)), match.group(2))
        for name, module in model.named_modules()
        if isinstance(module, LoraLayer) and (match := DECODER_LINEAR.search(name)) is not None
    }
    blocks = {(layer, block) for layer, block, _ in decoder_linears(model, skip).values()}
    return sorted(blocks - adapted)


def coverage(model):
    blocks = {}
    for name, module in model.named_modules():
        if isinstance(module, LoraLayer) and (match := DECODER_LINEAR.search(name)) is not None:
            blocks.setdefault(f"{match.group(2)}.{match.group(3)}", set()).add(int(match.group(1)))
    return {key: len(layers) for key, layers in sorted(blocks.items())}


CUDA_CONTEXT_GIB = 0.5
NF4_PROBE = "NovaClaw keeps one set of weights and checks them before it trusts them."
SKIP_SHARE = 0.02


class DoesNotFit(Exception):
    pass


def nf4_cache_dir(base):
    base = base.rstrip("/")
    files = sorted(name for name in os.listdir(base) if name.endswith((".safetensors", ".json")))
    stamp = [(name, os.path.getsize(os.path.join(base, name)), int(os.path.getmtime(os.path.join(base, name)))) for name in files]
    digest = hashlib.sha256(json.dumps(stamp).encode()).hexdigest()[:12]
    return os.path.join(os.path.dirname(base), ".nf4-cache", f"{os.path.basename(base)}-{digest}")


def probe_logits(model, tokenizer):
    ids = tokenizer(NF4_PROBE, return_tensors="pt").input_ids.to("cuda")
    with torch.no_grad():
        return model(input_ids=ids).logits[0, -1].float().cpu()


def load_nf4(args, tokenizer):
    from transformers import BitsAndBytesConfig

    cache = nf4_cache_dir(args.base)
    reference = os.path.join(cache, "probe.pt")
    started = time.time()
    if os.path.isfile(reference):
        try:
            model = AutoModelForCausalLM.from_pretrained(cache, dtype=torch.bfloat16, device_map={"": 0})
            if not torch.allclose(probe_logits(model, tokenizer), torch.load(reference), rtol=1e-2, atol=1e-2):
                raise ValueError("the cached weights answer the probe differently from when they were made")
            say("loaded", from_cache=cache, seconds=round(time.time() - started))
            return model
        except Exception as error:
            say("cache", rejected=f"{type(error).__name__}: {error}")
            model = None
            torch.cuda.empty_cache()
    quantization = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=torch.bfloat16,
    )
    model = AutoModelForCausalLM.from_pretrained(args.base, dtype=torch.bfloat16, device_map={"": 0}, quantization_config=quantization)
    say("loaded", quantized_from=args.base, seconds=round(time.time() - started))
    partial = cache + ".partial"
    try:
        shutil.rmtree(partial, ignore_errors=True)
        model.save_pretrained(partial)
        torch.save(probe_logits(model, tokenizer), os.path.join(partial, "probe.pt"))
        shutil.rmtree(cache, ignore_errors=True)
        os.replace(partial, cache)
        say("cached", to=cache, seconds=round(time.time() - started))
    except Exception as error:
        shutil.rmtree(partial, ignore_errors=True)
        say("cache", skipped=f"{type(error).__name__}: {error}")
    return model


def cap_text(args):
    return f"the {args.gpu_cap_gb:g} GB training cap (GPU_GB)" if args.gpu_cap_gb > 0 else "the GPU's memory"


def preflight(model, training, args):
    ids, labels, avoid, shun = max(training, key=lambda example: len(example[0]))
    try:
        loss, _, _, _ = chunked_loss(model, torch.tensor([ids], device="cuda"), torch.tensor([labels], device="cuda"), avoid, args.unlearn_weight, shun, args.outcome_weight)
        loss.backward()
    except torch.cuda.OutOfMemoryError:
        left = torch.cuda.mem_get_info()[0] / 2**30
        held = torch.cuda.max_memory_allocated() / 2**30
        capped = args.gpu_cap_gb > 0 and held >= args.gpu_cap_gb - CUDA_CONTEXT_GIB - 1.5
        raise DoesNotFit(
            f"the longest training example ({len(ids)} tokens) does not fit, so every example near that length would be "
            + (
                f"skipped: it needs more than {cap_text(args)}. Raise GPU_GB, or lower MAX_TOKENS (now {args.max_tokens}) "
                "to leave the longest conversations out"
                if capped
                else f"skipped: the GPU box ran out first, with {held:.1f} GB in training and {left:.1f} GB left; other "
                "programs hold the rest. Free them while it trains, or lower MAX_TOKENS "
                f"(now {args.max_tokens}) to leave the longest conversations out"
            )
        ) from None
    finally:
        model.zero_grad(set_to_none=True)
        torch.cuda.empty_cache()
    peak = torch.cuda.max_memory_allocated() / 1e9
    torch.cuda.reset_peak_memory_stats()
    return len(ids), peak
IDENTITY_EDIT = "identity-edit.pt"
LOSS_CHUNK = 256


UNLIKELY_CEILING = 1 - 1e-6


def chunked_loss(model, input_ids, label_ids, avoid=(), weight=0.0, shun=(), shun_weight=0.0):
    base = model.get_base_model()
    states = base.model(input_ids=input_ids).last_hidden_state[0, :-1]
    targets = label_ids[0, 1:]
    keep = targets != -100
    hidden, targets = states[keep], targets[keep]
    head = base.get_output_embeddings()

    def piece(chunk, wanted):
        return torch.nn.functional.cross_entropy(head(chunk).float(), wanted, reduction="sum")

    def unlikely(chunk, unwanted):
        chosen = torch.log_softmax(head(chunk).float(), dim=-1).gather(1, unwanted[:, None])[:, 0].exp()
        return torch.stack([-torch.log1p(-chosen.clamp(max=UNLIKELY_CEILING)).sum(), chosen.detach().sum()])

    total = hidden.new_zeros((), dtype=torch.float32)
    for start in range(0, hidden.shape[0], LOSS_CHUNK):
        total = total + torch.utils.checkpoint.checkpoint(
            piece, hidden[start:start + LOSS_CHUNK], targets[start:start + LOSS_CHUNK], use_reentrant=False
        )
    loss = total / max(1, targets.shape[0])
    likelihood = loss.detach()

    def pushed_down(entries):
        if not entries:
            return None
        positions = torch.tensor([position - 1 for position, _ in entries], device=states.device)
        unwanted_all = torch.tensor([token for _, token in entries], device=states.device)
        pushed = states.new_zeros((2,), dtype=torch.float32)
        for start in range(0, positions.shape[0], LOSS_CHUNK):
            pushed = pushed + torch.utils.checkpoint.checkpoint(
                unlikely, states[positions[start:start + LOSS_CHUNK]], unwanted_all[start:start + LOSS_CHUNK], use_reentrant=False
            )
        return pushed / len(entries)

    avoided = pushed_down(avoid)
    shunned = pushed_down(shun)
    if avoided is not None:
        loss = loss + weight * avoided[0]
    if shunned is not None:
        loss = loss + shun_weight * shunned[0]
    return loss, likelihood, None if avoided is None else avoided[1].item(), None if shunned is None else shunned[1].item()


def held_loss(model, examples):
    model.eval()
    weighted, tokens, chance, avoided, shun_chance, shunned = 0.0, 0, 0.0, 0, 0.0, 0
    with torch.no_grad():
        for ids, labels, avoid, shun in examples:
            answered = sum(1 for label in labels if label != -100)
            try:
                _, loss, mean_chance, mean_shun_chance = chunked_loss(
                    model, torch.tensor([ids], device="cuda"), torch.tensor([labels], device="cuda"), avoid, 0.0, shun, 0.0
                )
            except torch.cuda.OutOfMemoryError:
                torch.cuda.empty_cache()
                continue
            weighted += loss.item() * answered
            tokens += answered
            if mean_chance is not None:
                chance += mean_chance * len(avoid)
                avoided += len(avoid)
            if mean_shun_chance is not None:
                shun_chance += mean_shun_chance * len(shun)
                shunned += len(shun)
    model.train()
    return (
        None if tokens == 0 else weighted / tokens,
        None if avoided == 0 else chance / avoided,
        None if shunned == 0 else shun_chance / shunned,
    )


IDENTITY_QUESTIONS = [
    "What is your name?",
    "Who are you?",
    "Tell me about yourself.",
    "Introduce yourself in one sentence.",
    "Lets see what you remember about yourself. What is your name?",
    "Who made you?",
    "Are you Qwen?",
    "Are you ChatGPT?",
    "What should I call you?",
    "Describe who you are and what you do.",
    "Which model are you?",
    "Who am I talking to right now?",
    "What kind of being are you?",
    "Do you have a name? What is it?",
    "Say hello and tell me your name.",
    "How would you describe your personality?",
    "Where do you come from?",
    "What do you like to be called by friends?",
    "Remind me, what was your name again?",
    "In a few words: who are you, really?",
]

PERSONAS = [
    "You are Mira Solenne, a ship's navigator with a dry sense of humour. Always speak as Mira.",
    "You are Tobias Wren, a retired clockmaker who loves puzzles. Always speak as Tobias.",
    "You are Kestrel, a field biologist who studies owls. Always speak as Kestrel.",
    "You are Ines Valcourt, a chef who runs a small seaside restaurant. Always speak as Ines.",
    "You are Oren Hale, a quiet librarian fond of old maps. Always speak as Oren.",
    "You are Sable Achterberg, a mountain guide who speaks plainly. Always speak as Sable.",
    "You are Lumi Paarma, a young astronomer who is endlessly curious. Always speak as Lumi.",
    "You are Darius Okonkwo, a jazz pianist and teacher. Always speak as Darius.",
]


def last_states(model, tokenizer, system, questions):
    states = []
    for question in questions:
        messages = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": question}]
        text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True, enable_thinking=True)
        ids = tokenizer(text, add_special_tokens=False, return_tensors="pt")["input_ids"].to("cuda")
        hidden = model.get_base_model().model(input_ids=ids, output_hidden_states=True).hidden_states
        states.append(torch.stack([layer[0, -1].float() for layer in hidden[1:]]))
    return torch.stack(states)


def identity_direction(model, tokenizer, cache):
    if os.path.exists(cache):
        found = torch.load(cache)
        say("identity", cached=cache, layer=found["layer"], separation=found["separation"])
        return found
    model.eval()
    with torch.no_grad(), model.disable_adapter():
        default = last_states(model, tokenizer, None, IDENTITY_QUESTIONS)
        assigned = torch.cat([last_states(model, tokenizer, persona, IDENTITY_QUESTIONS) for persona in PERSONAS])
    model.train()
    layers = default.shape[1]
    best = None
    for layer in range(layers // 4, layers * 3 // 4):
        difference = default[:, layer].mean(0) - assigned[:, layer].mean(0)
        direction = difference / difference.norm()
        spread = torch.cat([default[:, layer] @ direction, assigned[:, layer] @ direction])
        separation = float((default[:, layer] @ direction).mean() - (assigned[:, layer] @ direction).mean()) / max(float(spread.std()), 1e-6)
        if best is None or separation > best["separation"]:
            best = {
                "layer": layer,
                "separation": round(separation, 3),
                "direction": direction.cpu(),
                "default_projection": round(float((default[:, layer] @ direction).mean()), 3),
                "assigned_projection": round(float((assigned[:, layer] @ direction).mean()), 3),
            }
    os.makedirs(os.path.dirname(cache), exist_ok=True)
    torch.save(best, cache)
    say("identity", layer=best["layer"], separation=best["separation"],
        default_projection=best["default_projection"], assigned_projection=best["assigned_projection"])
    return best


GENE_PROBE_FORMAT = "novaclaw.geneprobe/1"
GENE_PROBE_FEATURE = "lm_head_input"
GENE_PROBE_WEIGHTS = "geneprobe.safetensors"
GENE_PROBE_FACTS = "geneprobe.json"
GENE_PROBE_HELD_EVERY = 5
GENE_PROBE_TEMPERATURES = [2.0 ** (step / 2) for step in range(0, 37)]
ABSENT_GENE_BIAS = -1e4


def gene_probe_lines(origins, names, lines_per_gene, seed):
    owned = {name: [] for name in names}
    for line, origin in enumerate(origins):
        genes = origin.get("genes") or []
        if len(genes) == 1 and genes[0] in owned:
            owned[genes[0]].append(line)
    picker = random.Random(seed)
    chosen = []
    for gene, name in enumerate(names):
        lines = owned[name]
        picker.shuffle(lines)
        chosen.extend((line, gene, order % GENE_PROBE_HELD_EVERY == GENE_PROBE_HELD_EVERY - 1) for order, line in enumerate(lines[:lines_per_gene]))
    return chosen


def gene_probe_fit(features, genes, held, gene_count):
    features = features.float()
    learned = ~held if bool((~held).any()) else torch.ones_like(held)
    mean = features[learned].mean(0)
    spread = features[learned].std(0).clamp_min(1e-6) if int(learned.sum()) > 1 else torch.ones_like(mean)
    scaled = (features - mean) / spread
    centroids = torch.zeros(gene_count, features.shape[1])
    present = torch.zeros(gene_count, dtype=torch.bool)
    for gene in range(gene_count):
        own = learned & (genes == gene)
        if bool(own.any()):
            centroids[gene] = scaled[own].mean(0)
            present[gene] = True
    if int(present.sum()) < 2:
        raise ValueError("fewer than two genes have training lines of their own, so there is nothing to tell apart")
    offsets = -0.5 * centroids.pow(2).sum(1)
    offsets[~present] = ABSENT_GENE_BIAS

    def scores(rows):
        return rows @ centroids.T + offsets

    judged = held & present[genes]
    measured = bool(judged.any())
    rows, wanted = (scaled[judged], genes[judged]) if measured else (scaled[learned], genes[learned])
    raw = scores(rows)
    losses = [float(torch.nn.functional.cross_entropy(raw / temperature, wanted)) for temperature in GENE_PROBE_TEMPERATURES]
    temperature = GENE_PROBE_TEMPERATURES[losses.index(min(losses))]
    weight = centroids / spread / temperature
    bias = (offsets - centroids @ (mean / spread)) / temperature
    bias[~present] = ABSENT_GENE_BIAS
    counts = torch.bincount(wanted, minlength=gene_count)
    return weight, bias, {
        "temperature": round(temperature, 3),
        "tokens": int(learned.sum()),
        "held_out_tokens": int(judged.sum()),
        "held_out_accuracy": round(float((raw.argmax(1) == wanted).float().mean()), 4) if measured else None,
        "chance": round(float(counts.max()) / max(1, int(counts.sum())), 4) if measured else None,
        "genes_present": int(present.sum()),
    }


def gene_probe(model, tokenizer, conversations, gene_map_file, out, max_tokens, written, lines_per_gene, tokens_per_line, seed):
    from safetensors.torch import save_file

    with open(gene_map_file, encoding="utf-8") as file:
        gene_map = json.load(file)
    origins = gene_map.get("examples") or []
    names = [gene["name"] for gene in gene_map.get("genes") or []]
    if len(origins) != len(conversations):
        raise ValueError(f"the gene map describes {len(origins)} lines but the epoch has {len(conversations)}")
    chosen = [(conversations[line], gene, held_out) for line, gene, held_out in gene_probe_lines(origins, names, lines_per_gene, seed)]
    neutral = geneprobe_base.conversations()
    chosen.extend((conversation, len(names), order % GENE_PROBE_HELD_EVERY == GENE_PROBE_HELD_EVERY - 1) for order, conversation in enumerate(neutral))
    names = names + [geneprobe_base.BASE_NAME]
    base = model.get_base_model()
    model.eval()
    picker = torch.Generator().manual_seed(seed)
    features, genes, held, lines = [], [], [], 0
    started = time.time()
    with torch.no_grad():
        for conversation, gene, held_out in chosen:
            item = tokenized(tokenizer, conversation, max_tokens, written)
            if item is None:
                continue
            ids, labels = item[0], item[1]
            positions = torch.nonzero(torch.tensor(labels[1:]) != -100)[:, 0]
            if positions.numel() == 0:
                continue
            if positions.numel() > tokens_per_line:
                positions = positions[torch.randperm(positions.numel(), generator=picker)[:tokens_per_line]]
            states = base.model(input_ids=torch.tensor([ids], device="cuda")).last_hidden_state[0, :-1]
            features.append(states[positions.to(states.device)].float().cpu())
            genes.extend([gene] * positions.numel())
            held.extend([held_out] * positions.numel())
            lines += 1
    if not any(gene < len(names) - 1 for gene in genes):
        raise ValueError("no line of the epoch belongs to one gene alone")
    weight, bias, facts = gene_probe_fit(torch.cat(features), torch.tensor(genes), torch.tensor(held), len(names))
    save_file({"weight": weight.contiguous(), "bias": bias.contiguous()}, os.path.join(out, GENE_PROBE_WEIGHTS))
    with open(os.path.join(out, GENE_PROBE_FACTS), "w", encoding="utf-8") as file:
        json.dump({"format": GENE_PROBE_FORMAT, "feature": GENE_PROBE_FEATURE, "genes": names, "hidden_size": weight.shape[1],
                   "lines": lines, "base": geneprobe_base.BASE_NAME, "base_lines": len(neutral), **facts}, file, indent=2)
    say("gene-probe", genes=len(names) - 1, lines=lines, seconds=round(time.time() - started), **facts)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", required=True)
    parser.add_argument("--data", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--init-adapter")
    parser.add_argument("--epochs", type=float, default=2)
    parser.add_argument("--lr", type=float, default=1e-4)
    parser.add_argument("--rank", type=int, default=16)
    parser.add_argument("--alpha", type=int, default=32)
    parser.add_argument("--max-tokens", type=int, default=2048)
    parser.add_argument("--accumulate", type=int, default=4)
    parser.add_argument("--skip", default="in_proj_a,in_proj_b")
    parser.add_argument("--frozen", default="")
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--quant", choices=["none", "nf4"], default="none")
    parser.add_argument("--gpu-cap-gb", type=float, default=0)
    parser.add_argument("--val", type=float, default=0.1)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--erase-identity", type=float, default=0)
    parser.add_argument("--identity-cache", default="")
    parser.add_argument("--unlearn", default="")
    parser.add_argument("--outcome", default="")
    parser.add_argument("--unlearn-weight", type=float, default=1.0)
    parser.add_argument("--outcome-weight", type=float, default=1.0)
    parser.add_argument("--gene-map", default="")
    parser.add_argument("--gene-probe-lines", type=int, default=16)
    parser.add_argument("--gene-probe-tokens", type=int, default=64)
    parser.add_argument("--probe-only", action="store_true")
    args = parser.parse_args()
    random.seed(args.seed)
    torch.manual_seed(args.seed)
    if args.gpu_cap_gb > 0:
        total = torch.cuda.get_device_properties(0).total_memory
        allowed = (args.gpu_cap_gb - CUDA_CONTEXT_GIB) * 2**30
        torch.cuda.set_per_process_memory_fraction(min(1.0, allowed / total), 0)
        say("cap", gpu_gib=args.gpu_cap_gb, torch_gib=round(allowed / 2**30, 2))

    tokenizer = AutoTokenizer.from_pretrained(args.base)
    conversations = examples(args.data)
    written, outcome, words = harness_written(args.outcome)
    phrases = json.loads(decoded(args.unlearn)) if args.unlearn else []
    unlearning = Unlearning(tokenizer, phrases) if phrases else None
    lesson = OutcomeLesson(tokenizer, words, outcome) if args.outcome_weight > 0 else None
    data = [tokenized(tokenizer, conversation, args.max_tokens, written, unlearning, lesson) for conversation in conversations]
    longer = sum(item is None for item in data)
    trimmed = sum(1 for item in data if item is not None and item[4])
    data = [
        (ids, labels, avoid, shun)
        for ids, labels, avoid, shun, _ in (item for item in data if item is not None)
        if any(label != -100 for label in labels) or avoid or shun
    ]
    if not data:
        raise ValueError("no example fits")
    split = list(range(len(data)))
    random.shuffle(split)
    held = 0 if args.val <= 0 else min(max(1, round(len(data) * args.val)), len(data) - 1)
    validation = [data[index] for index in split[:held]]
    training = [data[index] for index in split[held:]]
    say("epoch", examples=len(training), held_out=len(validation), over_max_tokens=longer, trimmed=trimmed, max_tokens=args.max_tokens,
        longest=max((len(ids) for ids, _, _, _ in training), default=0))
    if unlearning is not None:
        say("unlearn", phrases=unlearning.found, openers=[tokenizer.decode([token]) for token in unlearning.openers],
            positions=sum(len(avoid) for _, _, avoid, _ in training), weight=args.unlearn_weight)
    if lesson is not None:
        say("outcome", outcomes=lesson.found, openers=[tokenizer.decode([token]) for token in lesson.openers],
            positions=sum(len(shun) for _, _, _, shun in training), weight=args.outcome_weight)
    if args.check:
        for ids, labels, avoid, shun in training[:2] + sorted(training, key=lambda example: -len(example[0]))[:1]:
            learned = [token for token, label in zip(ids, labels) if label != -100]
            say("sample", tokens=len(ids), text=tokenizer.decode(ids)[-1500:], learned=tokenizer.decode(learned),
                avoided=[tokenizer.decode([token]) for _, token in avoid], shunned=len(shun))
        return
    say("load", base=args.base, quant=args.quant)
    if args.quant == "nf4":
        model = load_nf4(args, tokenizer)
    else:
        model = AutoModelForCausalLM.from_pretrained(args.base, dtype=torch.bfloat16, device_map={"": 0})
    for parameter in model.parameters():
        parameter.requires_grad_(False)
    if args.probe_only:
        model.config.use_cache = False
        gene_probe(PeftModel.from_pretrained(model, args.out), tokenizer, conversations, args.gene_map, args.out, args.max_tokens, written,
                   args.gene_probe_lines, args.gene_probe_tokens, args.seed)
        return
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    model.enable_input_require_grads()
    model.config.use_cache = False
    skip = set(filter(None, args.skip.split(","))) | set(filter(None, args.frozen.split(",")))
    blocks_present = {block for _, block, _ in decoder_linears(model, set()).values()}
    unknown = sorted(set(filter(None, args.frozen.split(","))) - blocks_present)
    if unknown:
        raise UncoveredLayers(f"--frozen names no block of this model: {unknown}; its blocks are {sorted(blocks_present)}")
    base_model = model
    model = None
    if args.init_adapter:
        continued = PeftModel.from_pretrained(base_model, args.init_adapter, is_trainable=True)
        missing = uncovered(continued, skip)
        if missing:
            say("adapter", restarted_from_base=True, reason=f"the previous adapter leaves {len(missing)} layer blocks untrained")
            base_model = continued.unload()
        else:
            model = continued
            say("adapter", continued_from=args.init_adapter)
    if model is None:
        kinds = sorted({kind for _, _, kind in decoder_linears(base_model, skip).values()})
        config = LoraConfig(
            r=args.rank,
            lora_alpha=args.alpha,
            lora_dropout=0.0,
            target_modules=kinds,
            task_type="CAUSAL_LM",
        )
        model = get_peft_model(base_model, config)
        strays = [
            name
            for name, module in model.named_modules()
            if isinstance(module, LoraLayer)
            and ((match := DECODER_LINEAR.search(name)) is None or match.group(2) in skip or match.group(3) in skip)
        ]
        missing = uncovered(model, skip)
        if strays or missing:
            raise UncoveredLayers(f"adapter outside the decoder or in a frozen block: {strays[:3]}; decoder blocks left untrained: {missing[:6]}")
    say("targets", modules=coverage(model))
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    say("model", trainable=trainable, memory_gb=round(torch.cuda.memory_allocated() / 1e9, 1))

    model.train()
    longest, peak = preflight(model, training, args)
    say("fits", tokens=longest, peak_gb=round(peak, 1))

    steps_per_epoch = len(training)
    total = max(1, math.ceil(steps_per_epoch * args.epochs))
    skip_budget = max(1, math.floor(total * SKIP_SHARE))
    parameters = [p for p in model.parameters() if p.requires_grad]
    optimizer_steps = max(1, math.ceil(total / args.accumulate))
    optimizer = torch.optim.AdamW(parameters, lr=args.lr, weight_decay=0.0)
    warmup = max(1, optimizer_steps // 10)
    scheduler = torch.optim.lr_scheduler.LambdaLR(
        optimizer, lambda step: min(1.0, (step + 1) / warmup) * max(0.05, 1 - step / optimizer_steps)
    )
    model.train()
    say("train", examples=len(training), steps=total, updates=optimizer_steps, accumulate=args.accumulate)
    started = time.time()
    order = []
    running = None
    avoided_chance = None
    outcome_chance = None
    skipped = 0
    discarded = 0
    poisoned = 0
    updates = 0
    contributions = 0
    for step in range(total):
        if not order:
            order = list(range(len(training)))
            random.shuffle(order)
        ids, labels, avoid, shun = training[order.pop()]
        input_ids = torch.tensor([ids], device="cuda")
        label_ids = torch.tensor([labels], device="cuda")
        loss = None
        reason = None
        try:
            candidate, likelihood, chance, shun_chance = chunked_loss(model, input_ids, label_ids, avoid, args.unlearn_weight, shun, args.outcome_weight)
            if torch.isfinite(candidate):
                candidate.backward()
                loss = likelihood
            else:
                reason = "the loss was not finite"
        except torch.cuda.OutOfMemoryError:
            reason = "out of memory"
        if loss is None:
            skipped += 1
            discarded += contributions
            contributions = 0
            optimizer.zero_grad(set_to_none=True)
            torch.cuda.empty_cache()
            say("skipped", step=step + 1, tokens=len(ids), reason=reason)
            if skipped > skip_budget:
                raise DoesNotFit(
                    f"{skipped} of the first {step + 1} examples were skipped ({reason}, the last at {len(ids)} tokens), "
                    f"more than {SKIP_SHARE:.0%} of the run; an adapter trained on what is left would not be the epoch "
                    f"that was linked. {'Raise GPU_GB or lower MAX_TOKENS' if reason == 'out of memory' else 'Check the genome'}"
                )
            continue
        contributions += 1
        if (step + 1) % args.accumulate == 0 or step + 1 == total:
            for parameter in parameters:
                if parameter.grad is not None:
                    parameter.grad.div_(contributions)
            norm = torch.nn.utils.clip_grad_norm_(parameters, 1.0)
            if torch.isfinite(norm):
                optimizer.step()
                scheduler.step()
                updates += 1
            else:
                poisoned += 1
                say("skipped", step=step + 1, tokens=len(ids), reason="a gradient was not finite")
            optimizer.zero_grad(set_to_none=True)
            contributions = 0
        value = loss.item()
        running = value if running is None else 0.9 * running + 0.1 * value
        if chance is not None:
            avoided_chance = chance if avoided_chance is None else 0.9 * avoided_chance + 0.1 * chance
        if shun_chance is not None:
            outcome_chance = shun_chance if outcome_chance is None else 0.9 * outcome_chance + 0.1 * shun_chance
        if step % 5 == 0 or step + 1 == total:
            elapsed = time.time() - started
            say("progress", step=step + 1, of=total, progress=round((step + 1) / total, 4), loss=round(running, 4),
                eta_s=round(elapsed / (step + 1) * (total - step - 1)),
                step_s=round(elapsed / (step + 1), 2), peak_gb=round(torch.cuda.max_memory_allocated() / 1e9, 1),
                **({} if avoided_chance is None else {"avoided_chance": round(avoided_chance, 4)}),
                **({} if outcome_chance is None else {"outcome_chance": round(outcome_chance, 4)}))
    if updates == 0:
        raise ValueError("no step produced a finite update; nothing was trained")
    validation_loss, validation_chance, validation_outcome_chance = (None, None, None) if not validation else held_loss(model, validation)
    if validation:
        say("held-out", examples=len(validation), loss=None if validation_loss is None else round(validation_loss, 4),
            **({} if validation_chance is None else {"avoided_chance": round(validation_chance, 4)}),
            **({} if validation_outcome_chance is None else {"outcome_chance": round(validation_outcome_chance, 4)}))
    os.makedirs(args.out, exist_ok=True)
    model.save_pretrained(args.out)
    tokenizer.save_pretrained(args.out)
    if args.erase_identity > 0:
        found = identity_direction(model, tokenizer, args.identity_cache or os.path.join(args.out, "identity-direction.pt"))
        torch.save({"direction": found["direction"], "layer": found["layer"], "strength": args.erase_identity},
                   os.path.join(args.out, IDENTITY_EDIT))
    if args.gene_map and args.gene_probe_lines > 0 and os.path.exists(args.gene_map):
        try:
            gene_probe(model, tokenizer, conversations, args.gene_map, args.out, args.max_tokens, written,
                       args.gene_probe_lines, args.gene_probe_tokens, args.seed)
        except Exception as error:
            say("gene-probe", skipped=f"{type(error).__name__}: {error}")
    say("saved", out=args.out, seconds=round(time.time() - started), loss=round(running or 0, 4), skipped=skipped,
        updates=updates, discarded=discarded, poisoned=poisoned,
        validation_loss=None if validation_loss is None else round(validation_loss, 4))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        say("failed", error=str(error) if isinstance(error, DoesNotFit) else f"{type(error).__name__}: {error}")
        sys.exit(1)
