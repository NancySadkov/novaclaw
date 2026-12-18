from . import shares
from .hooks import note_once, report_once, when_imported, wrapped

RUNNER_MODULE = "vllm.v1.worker.gpu_model_runner"
BATCH_RUNNER_MODULE = "vllm.v1.worker.gpu.model_runner"
OUTPUTS_MODULE = "vllm.v1.outputs"


def asks_for_genes(state):
    params = getattr(state, "sampling_params", None)
    extra = getattr(params, "extra_args", None) or {}
    return bool(extra.get(shares.REQUEST_FLAG))


def adapter_folder(state):
    request = getattr(state, "lora_request", None)
    return getattr(request, "lora_path", "") or ""


def scored(tensors, hidden, what):
    if tensors is None or hidden is None:
        note_once(f"genes-absent:{what}", "novaclaw mod: no gene shares: log-probabilities %s, hidden states %s",
                  "missing" if tensors is None else "present", "missing" if hidden is None else "present")
        return False
    token_ids, logprobs = tensors.logprob_token_ids, tensors.logprobs
    if token_ids.dim() != 2 or logprobs.dim() != 2 or token_ids.shape != logprobs.shape:
        note_once(f"genes-shape:{what}", "novaclaw mod: no gene shares: log-probability tensors are shaped %s and %s",
                  tuple(token_ids.shape), tuple(logprobs.shape))
        return False
    return True


def with_columns(tensors, hidden, spans):
    import torch

    token_ids, logprobs = tensors.logprob_token_ids, tensors.logprobs
    rows = token_ids.shape[0]
    gene_ids = torch.full((rows, shares.TOP_GENES), shares.NO_GENE, dtype=token_ids.dtype, device=token_ids.device)
    gene_shares = torch.zeros((rows, shares.TOP_GENES), dtype=logprobs.dtype, device=logprobs.device)
    filled = False
    for span, folder in spans:
        found = shares.probe(folder, hidden.device, hidden.shape[-1])
        if found is None:
            note_once(f"genes-probe:{folder}", "novaclaw mod: no gene shares for adapter '%s': it has no usable gene probe", folder)
            continue
        note_once(f"genes-on:{folder}", "novaclaw mod: gene shares on for adapter '%s' (%s genes)", folder, found[0].shape[0])
        ids, values = shares.gene_columns(hidden[span], found[0], found[1])
        gene_ids[span, : ids.shape[1]] = ids.to(gene_ids.dtype)
        gene_shares[span, : values.shape[1]] = values.to(gene_shares.dtype)
        filled = True
    if not filled:
        return None
    return tensors._replace(
        logprob_token_ids=torch.cat([token_ids, gene_ids], dim=1),
        logprobs=torch.cat([logprobs, gene_shares], dim=1),
    )


def with_gene_columns(runner, output, hidden, metadata):
    import torch

    request_ids = list(runner.input_batch.req_ids)
    states = [runner.requests.get(request_id) for request_id in request_ids]
    wanted = [index for index, state in enumerate(states) if state is not None and asks_for_genes(state)]
    if not wanted:
        return output
    tensors = output.logprobs_tensors
    if not scored(tensors, hidden, "step"):
        return output
    rows, requests = tensors.logprob_token_ids.shape[0], len(request_ids)
    if metadata is None:
        if rows != requests or hidden.shape[0] != requests:
            note_once("genes-rows", "novaclaw mod: no gene shares: %s score rows and %s hidden rows for %s requests",
                      rows, hidden.shape[0], requests)
            return output
        per_request = 1
        hidden_rows = torch.arange(rows, device=hidden.device)
    else:
        per_request = output.sampled_token_ids.shape[-1]
        if rows != requests * per_request:
            note_once("genes-speculative-rows", "novaclaw mod: no gene shares: %s score rows for %s requests of %s tokens, %s hidden rows",
                      rows, requests, per_request, hidden.shape[0])
            return output
        starts = torch.zeros_like(metadata.cu_num_sampled_tokens)
        starts[1:] = metadata.cu_num_sampled_tokens[:-1]
        hidden_rows = shares.speculative_rows(starts, per_request, hidden.shape[0])
    spans = [(slice(index * per_request, (index + 1) * per_request), adapter_folder(states[index])) for index in wanted]
    made = with_columns(tensors, hidden[hidden_rows], spans)
    if made is not None:
        output.logprobs_tensors = made
    return output


def gene_requests(runner):
    kept = getattr(runner, "novaclaw_gene_requests", None)
    if kept is None:
        kept = {}
        runner.novaclaw_gene_requests = kept
    return kept


def remember_requests(runner, scheduler_output):
    kept = gene_requests(runner)
    for added in getattr(scheduler_output, "scheduled_new_reqs", None) or ():
        if asks_for_genes(added):
            kept[added.req_id] = adapter_folder(added)
        else:
            kept.pop(added.req_id, None)


def request_bounds(tensors, rows):
    on_device = getattr(tensors, "cu_num_generated_tokens_tensor", None)
    if on_device is not None:
        return [int(bound) for bound in on_device.tolist()]
    listed = getattr(tensors, "cu_num_generated_tokens", None)
    if listed is not None:
        return [int(bound) for bound in listed]
    return list(range(rows + 1))


def with_batch_gene_columns(runner, output, hidden_states, input_batch):
    kept = getattr(runner, "novaclaw_gene_requests", None)
    if not kept:
        return
    request_ids = list(input_batch.req_ids)
    wanted = [index for index, request_id in enumerate(request_ids) if request_id in kept]
    if not wanted:
        return
    if getattr(runner, "batch_sharder", None) is not None:
        note_once("genes-sharded", "novaclaw mod: no gene shares: sampling is sharded across GPUs, which the mod does not follow")
        return
    tensors = output.logprobs_tensors
    if not scored(tensors, hidden_states, "batch"):
        return
    hidden = hidden_states[input_batch.logits_indices]
    rows = tensors.logprob_token_ids.shape[0]
    bounds = request_bounds(tensors, rows)
    if hidden.shape[0] != rows or len(bounds) != len(request_ids) + 1 or bounds[-1] != rows:
        note_once("genes-batch-rows", "novaclaw mod: no gene shares: %s score rows, %s hidden rows, request bounds %s",
                  rows, hidden.shape[0], bounds[:9])
        return
    spans = [(slice(bounds[index], bounds[index + 1]), kept[request_ids[index]]) for index in wanted]
    made = with_columns(tensors, hidden, spans)
    if made is not None:
        output.logprobs_tensors = made


def patch_runner(module):
    runner = module.GPUModelRunner

    def around_sample_tokens(original):
        def sample_tokens(self, *args, **kwargs):
            state = getattr(self, "execute_model_state", None)
            self.novaclaw_sample_hidden = getattr(state, "sample_hidden_states", None)
            try:
                return original(self, *args, **kwargs)
            finally:
                self.novaclaw_sample_hidden = None

        return sample_tokens

    def around_sample(original):
        def _sample(self, logits, spec_decode_metadata, *args, **kwargs):
            output = original(self, logits, spec_decode_metadata, *args, **kwargs)
            try:
                return with_gene_columns(self, output, getattr(self, "novaclaw_sample_hidden", None), spec_decode_metadata)
            except Exception:
                report_once("genes", "novaclaw mod: gene shares failed; replies continue without them")
                return output

        return _sample

    wrapped(runner, "sample_tokens", around_sample_tokens)
    wrapped(runner, "_sample", around_sample)


def patch_batch_runner(module):
    runner = module.GPUModelRunner

    def around_add(original):
        def add_requests(self, scheduler_output, *args, **kwargs):
            added = original(self, scheduler_output, *args, **kwargs)
            try:
                remember_requests(self, scheduler_output)
            except Exception:
                report_once("genes-remember", "novaclaw mod: a request's gene flag could not be read; it runs without gene shares")
            return added

        return add_requests

    def around_remove(original):
        def _remove_request(self, req_id, *args, **kwargs):
            kept = getattr(self, "novaclaw_gene_requests", None)
            if kept:
                kept.pop(req_id, None)
            return original(self, req_id, *args, **kwargs)

        return _remove_request

    def around_sample(original):
        def sample(self, hidden_states, input_batch, *args, **kwargs):
            sampled = original(self, hidden_states, input_batch, *args, **kwargs)
            try:
                with_batch_gene_columns(self, sampled[0], hidden_states, input_batch)
            except Exception:
                report_once("genes-batch", "novaclaw mod: gene shares failed; replies continue without them")
            return sampled

        return sample

    wrapped(runner, "add_requests", around_add)
    wrapped(runner, "_remove_request", around_remove)
    wrapped(runner, "sample", around_sample)


def patch_outputs(module):
    import torch

    tensors = module.LogprobsTensors
    original = tensors.empty_cpu

    def empty_cpu(num_positions, num_tokens_per_position):
        made = original(num_positions, num_tokens_per_position)
        for tensor in (made.logprob_token_ids, made.logprobs, made.selected_token_ranks):
            if isinstance(tensor, torch.Tensor):
                tensor.zero_()
        return made

    if not getattr(original, "novaclaw_wrapped", False):
        empty_cpu.novaclaw_wrapped = True
        tensors.empty_cpu = staticmethod(empty_cpu)


def install():
    when_imported(RUNNER_MODULE, patch_runner)
    when_imported(BATCH_RUNNER_MODULE, patch_batch_runner)
    when_imported(OUTPUTS_MODULE, patch_outputs)
