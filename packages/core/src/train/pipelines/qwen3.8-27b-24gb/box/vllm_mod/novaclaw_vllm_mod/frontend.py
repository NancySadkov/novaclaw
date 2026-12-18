import contextvars
import inspect
import json
import time

from . import shares
from .hooks import note_once, report_once, when_imported, wrapped

PROTOCOL_MODULE = "vllm.entrypoints.openai.chat_completion.protocol"
SERVING_MODULE = "vllm.entrypoints.openai.chat_completion.serving"
LOGPROBS_MODULE = "vllm.v1.engine.logprobs"

GENE_FIELD = "gene_statistics"
CONTEXT_FIELD = "context_logprobs"
GENES_KEY = shares.NO_GENE
LOWEST_LOGPROB = -9999.0

GENE_NAMES = contextvars.ContextVar("novaclaw_gene_names", default=None)


def asked(request, field):
    extras = getattr(request, "model_extra", None) or {}
    value = extras.get(field, getattr(request, field, None))
    return value is True or value == 1 or value == "true"


def patch_protocol(module):
    def around(original):
        def to_sampling_params(self, *args, **kwargs):
            params = original(self, *args, **kwargs)
            try:
                if asked(self, GENE_FIELD):
                    if params.logprobs is not None and not getattr(params, "flat_logprobs", False):
                        params.extra_args = {**(params.extra_args or {}), shares.REQUEST_FLAG: True}
                        note_once("genes-asked", "novaclaw mod: a request asked for gene shares")
                    else:
                        note_once("genes-unscored", "novaclaw mod: gene shares were asked for without \"logprobs\": true; none are sent")
                if asked(self, CONTEXT_FIELD) and params.prompt_logprobs is None and not getattr(params, "flat_logprobs", False):
                    params.prompt_logprobs = 0
                    params.skip_reading_prefix_cache = False
            except Exception:
                report_once("params", "novaclaw mod: request flags could not be applied; the request runs stock")
            return params

        return to_sampling_params

    wrapped(module.ChatCompletionRequest, "to_sampling_params", around)


def without_gene_columns(lists):
    token_ids, logprobs = lists.logprob_token_ids, lists.logprobs
    try:
        kept_ids, kept_logprobs, genes = shares.split_columns(token_ids, logprobs)
    except Exception:
        report_once("split", "novaclaw mod: gene columns could not be read; they are dropped")
        keep = token_ids[0] >= 0
        kept_ids, kept_logprobs, genes = token_ids[:, keep], logprobs[:, keep], []
    if genes is None:
        return lists, None
    return lists._replace(logprob_token_ids=kept_ids, logprobs=kept_logprobs), genes


def patch_logprobs(module):
    from vllm.logprobs import Logprob

    processor = module.LogprobsProcessor

    def around_sample(original):
        def _update_sample_logprobs(self, logprobs_lists):
            plain, genes = without_gene_columns(logprobs_lists)
            kept = self.logprobs if isinstance(self.logprobs, list) else None
            before = 0 if kept is None else len(kept)
            original(self, plain)
            if not genes or kept is None:
                return
            note_once("genes-arrived", "novaclaw mod: gene shares arrive from the engine")
            for offset, row in enumerate(genes):
                entry = kept[before + offset] if before + offset < len(kept) else None
                if isinstance(entry, dict):
                    carrier = Logprob(logprob=0.0, rank=None, decoded_token="")
                    carrier.novaclaw_genes = row
                    entry[GENES_KEY] = carrier

        return _update_sample_logprobs

    def around_prompt(original):
        def _update_prompt_logprobs(self, prompt_logprobs_tensors):
            token_ids, logprobs, ranks = prompt_logprobs_tensors[0], prompt_logprobs_tensors[1], prompt_logprobs_tensors[2]
            try:
                first = shares.first_computed(ranks.tolist())
            except Exception:
                report_once("prompt", "novaclaw mod: prompt scores could not be trimmed; they pass through whole")
                first = 0
            if first == 0:
                return original(self, prompt_logprobs_tensors)
            return original(self, (token_ids[first:], logprobs[first:], ranks[first:]))

        return _update_prompt_logprobs

    wrapped(processor, "_update_sample_logprobs", around_sample)
    wrapped(processor, "_update_prompt_logprobs", around_prompt)


def taken_genes(top_logprobs):
    found = {}
    for index, step in enumerate(top_logprobs or ()):
        if isinstance(step, dict) and GENES_KEY in step:
            found[index] = getattr(step.pop(GENES_KEY), "novaclaw_genes", [])
    return found


def with_genes(entry, pairs):
    return type(entry).model_validate({**entry.model_dump(), "genes": pairs})


def names_for(serving, request):
    try:
        adapters = getattr(getattr(serving, "models", None), "lora_requests", None) or {}
        adapter = adapters.get(getattr(request, "model", None))
        return shares.gene_names(getattr(adapter, "lora_path", "") or "")
    except Exception:
        report_once("names", "novaclaw mod: the adapter's gene names could not be read; no gene shares are sent")
        return None


def context_scores(result):
    scored = getattr(result, "prompt_logprobs", None)
    if not scored:
        return None
    tokens, logprobs = [], []
    for entry in scored:
        if not entry:
            continue
        first = next(iter(entry.values()))
        tokens.append(first.decoded_token or "")
        logprobs.append(round(max(float(first.logprob), LOWEST_LOGPROB), 4))
    return {"token": tokens, "logprob": logprobs}


def context_chunk(scores, request_id, model_name):
    body = {
        "id": request_id,
        "object": "chat.completion.chunk",
        "created": int(time.time()),
        "model": model_name,
        "choices": [],
        CONTEXT_FIELD: scores,
    }
    return f"data: {json.dumps(body, ensure_ascii=False)}\n\n"


def patch_serving(module):
    serving = module.OpenAIServingChat

    def around_logprobs(original):
        signature = inspect.signature(original)

        def _create_chat_logprobs(self, *args, **kwargs):
            try:
                bound = signature.bind(self, *args, **kwargs)
                genes = taken_genes(bound.arguments.get("top_logprobs"))
            except Exception:
                report_once("take", "novaclaw mod: gene shares could not be taken from a reply; it goes out without them")
                genes = {}
            made = original(self, *args, **kwargs)
            names = GENE_NAMES.get()
            if genes and not names:
                note_once("genes-unnamed", "novaclaw mod: gene shares arrived but the adapter's gene names are not known here; none are sent")
            if not genes or not names or not made.content:
                return made
            try:
                for index, row in genes.items():
                    if index < len(made.content):
                        made.content[index] = with_genes(made.content[index], shares.pairs(row, names))
            except Exception:
                report_once("attach", "novaclaw mod: gene shares could not be attached to a reply; it goes out without them")
            return made

        return _create_chat_logprobs

    def around_stream(original):
        signature = inspect.signature(original)

        async def chat_completion_stream_generator(self, *args, **kwargs):
            pending = []
            call_args, call_kwargs, request_id, model_name = (self, *args), kwargs, "", ""
            try:
                bound = signature.bind(self, *args, **kwargs)
                request = bound.arguments["request"]
                request_id, model_name = bound.arguments["request_id"], bound.arguments["model_name"]
                GENE_NAMES.set(names_for(self, request) if asked(request, GENE_FIELD) else None)
                if asked(request, CONTEXT_FIELD):
                    results = bound.arguments["result_generator"]

                    async def watched():
                        async for result in results:
                            try:
                                scores = context_scores(result)
                                if scores is not None:
                                    pending.append(scores)
                            except Exception:
                                report_once("context", "novaclaw mod: context scores could not be read; the reply goes out without them")
                            yield result

                    bound.arguments["result_generator"] = watched()
                    call_args, call_kwargs = bound.args, bound.kwargs
            except Exception:
                report_once("stream", "novaclaw mod: a stream could not be prepared; it runs stock")
            async for data in original(*call_args, **call_kwargs):
                while pending:
                    yield context_chunk(pending.pop(0), request_id, model_name)
                yield data

        return chat_completion_stream_generator

    def around_full(original):
        signature = inspect.signature(original)

        async def chat_completion_full_generator(self, *args, **kwargs):
            try:
                request = signature.bind(self, *args, **kwargs).arguments["request"]
                GENE_NAMES.set(names_for(self, request) if asked(request, GENE_FIELD) else None)
            except Exception:
                report_once("full", "novaclaw mod: a reply could not be prepared for gene shares; it goes out without them")
            return await original(self, *args, **kwargs)

        return chat_completion_full_generator

    wrapped(serving, "_create_chat_logprobs", around_logprobs)
    wrapped(serving, "chat_completion_stream_generator", around_stream)
    wrapped(serving, "chat_completion_full_generator", around_full)


def install():
    when_imported(PROTOCOL_MODULE, patch_protocol)
    when_imported(LOGPROBS_MODULE, patch_logprobs)
    when_imported(SERVING_MODULE, patch_serving)
