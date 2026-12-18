"""
Self-check: python3 -m novaclaw_vllm_mod.check

Runs the mod against the vLLM installed beside it, on the CPU, without loading a model or touching a
running server. It prints one JSON line and exits non-zero when a hook no longer fits this vLLM.
"""

import asyncio
import json
import os
import sys
import tempfile
from types import SimpleNamespace

os.environ.setdefault("CUDA_VISIBLE_DEVICES", "")

FAILURES = []
PASSED = []


def check(name, condition, detail=""):
    (PASSED if condition else FAILURES).append(name if condition else f"{name}: {detail}")


def probe_folder(torch, width, names):
    from safetensors.torch import save_file

    from . import shares

    folder = tempfile.mkdtemp(prefix="novaclaw-geneprobe-")
    weight = torch.zeros(len(names), width)
    for index in range(len(names)):
        weight[index, index] = 20.0
    save_file({"weight": weight, "bias": torch.zeros(len(names))}, os.path.join(folder, shares.PROBE_WEIGHTS))
    with open(os.path.join(folder, shares.PROBE_FACTS), "w", encoding="utf-8") as file:
        json.dump({"format": shares.FORMAT, "feature": shares.FEATURE, "genes": names}, file)
    return folder


def runner_for(folder, flagged=True):
    params = SimpleNamespace(extra_args={"gene_statistics": True} if flagged else None)
    state = SimpleNamespace(sampling_params=params, lora_request=SimpleNamespace(lora_path=folder))
    return SimpleNamespace(input_batch=SimpleNamespace(req_ids=["a"]), requests={"a": state})


def engine_checks(torch, folder, names):
    from vllm.v1.outputs import LogprobsTensors, SamplerOutput
    from vllm.v1.sample.rejection_sampler import RejectionSampler

    from . import engine, shares

    width = 16
    plain = lambda rows: LogprobsTensors(
        torch.arange(rows, dtype=torch.int64).unsqueeze(1) + 100, torch.full((rows, 1), -0.5), torch.ones(rows, dtype=torch.int64)
    )

    hidden = torch.zeros(1, width)
    hidden[0, 2] = 1.0
    output = SamplerOutput(sampled_token_ids=torch.tensor([[100]], dtype=torch.int32), logprobs_tensors=plain(1))
    made = engine.with_gene_columns(runner_for(folder), output, hidden, None).logprobs_tensors
    check("plain step appends gene columns", made.logprob_token_ids.shape == (1, 1 + shares.TOP_GENES), str(made.logprob_token_ids.shape))
    check("plain step names the right gene first", int(made.logprob_token_ids[0, 1]) == shares.gene_id(2), str(made.logprob_token_ids[0].tolist()))
    check("plain step keeps the token column", int(made.logprob_token_ids[0, 0]) == 100 and float(made.logprobs[0, 0]) == -0.5)

    untouched = SamplerOutput(sampled_token_ids=torch.tensor([[100]], dtype=torch.int32), logprobs_tensors=plain(1))
    same = engine.with_gene_columns(runner_for(folder, flagged=False), untouched, hidden, None).logprobs_tensors
    check("an unflagged request is left alone", same.logprob_token_ids.shape == (1, 1))
    missing = SamplerOutput(sampled_token_ids=torch.tensor([[100]], dtype=torch.int32), logprobs_tensors=plain(1))
    none = engine.with_gene_columns(runner_for(tempfile.mkdtemp()), missing, hidden, None).logprobs_tensors
    check("an adapter without a probe is left alone", none.logprob_token_ids.shape == (1, 1))

    drafted = torch.zeros(3, width)
    for row, gene in enumerate((1, 3, 0)):
        drafted[row, gene] = 1.0
    metadata = SimpleNamespace(cu_num_sampled_tokens=torch.tensor([3]))
    sampled = torch.tensor([[100, 101, -1]], dtype=torch.int32)
    speculative = SamplerOutput(sampled_token_ids=sampled, logprobs_tensors=plain(3))
    made = engine.with_gene_columns(runner_for(folder), speculative, drafted, metadata).logprobs_tensors
    check("a speculative step has one gene row per sampled position", made.logprob_token_ids.shape[0] == 3)
    tokens, lists = RejectionSampler.parse_output(sampled, 1000, (), logprobs_tensors=made)
    check("rejected draft tokens drop their gene rows", tokens == [[100, 101]] and lists.logprob_token_ids.shape[0] == 2, str(tokens))
    first_genes = [shares.gene_index(int(row[1])) for row in lists.logprob_token_ids]
    check("accepted tokens keep their own genes", first_genes == [1, 3], str(first_genes))
    sliced = lists.slice_request(0, 2)
    check("a request's slice keeps the gene columns", sliced.logprob_token_ids.shape == lists.logprob_token_ids.shape)

    padded = [int(token) for token in made.logprob_token_ids[0, 1 + len(names):]]
    check("unused gene columns are marked empty", padded == [shares.NO_GENE] * (shares.TOP_GENES - len(names)), str(padded))

    class Unfilled:
        @staticmethod
        def empty_cpu(num_positions, num_tokens_per_position):
            return LogprobsTensors(
                torch.full((num_positions, num_tokens_per_position), 9, dtype=torch.int32),
                torch.full((num_positions, num_tokens_per_position), 9.0),
                torch.full((num_positions,), 9, dtype=torch.int32),
            )

    holder = SimpleNamespace(LogprobsTensors=Unfilled)
    engine.patch_outputs(holder)
    empty = holder.LogprobsTensors.empty_cpu(5, 1)
    check("uncomputed prompt rows start at zero", int(empty.selected_token_ranks.abs().sum()) == 0 and float(empty.logprobs.abs().sum()) == 0.0)
    return sliced


def batch_runner_checks(torch, folder, module):
    import numpy

    from vllm.v1.outputs import LogprobsTensors
    from vllm.v1.worker.gpu.sample.output import SamplerOutput

    from . import engine, shares

    width = 16
    hidden_states = torch.zeros(9, width)
    for position, gene in ((4, 1), (5, 3), (6, 0), (8, 2)):
        hidden_states[position, gene] = 1.0
    batch = SimpleNamespace(
        req_ids=["a", "b"],
        logits_indices=torch.tensor([4, 5, 6, 8]),
        cu_num_logits_np=numpy.array([0, 3, 4]),
    )

    def output():
        tensors = LogprobsTensors(
            torch.arange(4, dtype=torch.int32).unsqueeze(1) + 100,
            torch.full((4, 1), -0.5),
            torch.ones(4, dtype=torch.int32),
            [0, 3, 4],
        )
        return SamplerOutput(
            sampled_token_ids=torch.tensor([[100, 101, 0], [103, 0, 0]]),
            logprobs_tensors=tensors,
            num_nans=None,
            num_sampled=torch.tensor([2, 1]),
        )

    runner = SimpleNamespace(batch_sharder=None)
    asking = SimpleNamespace(req_id="a", sampling_params=SimpleNamespace(extra_args={"gene_statistics": True}), lora_request=SimpleNamespace(lora_path=folder))
    stock = SimpleNamespace(req_id="b", sampling_params=SimpleNamespace(extra_args=None), lora_request=None)
    engine.remember_requests(runner, SimpleNamespace(scheduled_new_reqs=[asking, stock]))
    check("the batch runner remembers only the request that asked", runner.novaclaw_gene_requests == {"a": folder}, str(runner.novaclaw_gene_requests))
    made = output()
    engine.with_batch_gene_columns(runner, made, hidden_states, batch)
    lists = made.logprobs_tensors.to_cpu_nonblocking().tolists()
    check("a batch step appends gene columns", lists.logprob_token_ids.shape == (4, 1 + shares.TOP_GENES), str(lists.logprob_token_ids.shape))
    first = lists.slice_request(0, 2)
    genes = [shares.gene_index(int(row[1])) for row in first.logprob_token_ids]
    check("a batch step keeps each accepted token's own genes", genes == [1, 3], str(genes))
    other = lists.slice_request(1, 1)
    check("a request that did not ask gets empty gene columns", int(other.logprob_token_ids[0, 1]) == shares.NO_GENE, str(other.logprob_token_ids[0].tolist()))
    kept, _, split = shares.split_columns(other.logprob_token_ids, other.logprobs)
    check("empty gene columns leave the token row intact", kept.shape == (1, 1) and split == [[]], f"{kept.shape} {split}")
    quiet = output()
    engine.with_batch_gene_columns(SimpleNamespace(batch_sharder=None), quiet, hidden_states, batch)
    check("a batch with no asking request is left alone", quiet.logprobs_tensors.logprob_token_ids.shape == (4, 1))
    plain = SamplerOutput(
        sampled_token_ids=torch.tensor([[100], [101]]),
        logprobs_tensors=LogprobsTensors(torch.tensor([[100], [101]], dtype=torch.int32), torch.full((2, 1), -0.5), torch.ones(2, dtype=torch.int32)),
        num_nans=None,
        num_sampled=torch.tensor([1, 1]),
    )
    engine.with_batch_gene_columns(runner, plain, hidden_states, SimpleNamespace(req_ids=["a", "b"], logits_indices=torch.tensor([5, 8])))
    genes = [int(row[1]) for row in plain.logprobs_tensors.logprob_token_ids]
    check("a batch step without drafts has one row per request", genes == [shares.gene_id(3), shares.NO_GENE], str(genes))

    class Registering:
        def add_requests(self, scheduler_output):
            for added in scheduler_output.scheduled_new_reqs:
                self._remove_request(added.req_id)

        def _remove_request(self, req_id):
            return None

        def sample(self, hidden_states, input_batch, grammar_output):
            return output(), None, None

    engine.patch_batch_runner(SimpleNamespace(GPUModelRunner=Registering))
    registering = Registering()
    registering.batch_sharder = None
    registering.add_requests(SimpleNamespace(scheduled_new_reqs=[asking, stock]))
    check("registering a request keeps its gene flag", getattr(registering, "novaclaw_gene_requests", None) == {"a": folder}, str(getattr(registering, "novaclaw_gene_requests", None)))
    sampled = registering.sample(hidden_states, batch, None)
    check("the wrapped sample step adds gene columns", sampled[0].logprobs_tensors.logprob_token_ids.shape == (4, 1 + shares.TOP_GENES))
    registering._remove_request("a")
    check("a finished request is forgotten", registering.novaclaw_gene_requests == {})
    half_written = tempfile.mkdtemp(prefix="novaclaw-geneprobe-")
    from safetensors.torch import save_file

    save_file({"weight": torch.zeros(3, width), "bias": torch.zeros(3)}, os.path.join(half_written, shares.PROBE_WEIGHTS))
    with open(os.path.join(half_written, shares.PROBE_FACTS), "w", encoding="utf-8") as file:
        json.dump({"format": shares.FORMAT, "feature": shares.FEATURE, "genes": ["a", "b"]}, file)
    check("a probe whose names and weights disagree is refused", shares.probe(half_written, torch.device("cpu"), width) is None)
    with open(os.path.join(half_written, shares.PROBE_FACTS), "w", encoding="utf-8") as file:
        json.dump({"format": shares.FORMAT, "feature": shares.FEATURE, "genes": ["a", "b", "_base"]}, file)
    shares.WEIGHTS[half_written]["checked"] -= shares.RECHECK_SECONDS + 1
    check("a probe is read again once its two files agree", shares.probe(half_written, torch.device("cpu"), width) is not None)
    for wrapped_method in ("sample", "add_requests", "_remove_request"):
        check(f"the batch runner's {wrapped_method} is wrapped", getattr(getattr(module.GPUModelRunner, wrapped_method), "novaclaw_wrapped", False))


def frontend_checks(torch, folder, names, sliced):
    from vllm.entrypoints.openai.chat_completion.protocol import ChatCompletionRequest, ChatCompletionStreamResponse
    from vllm.entrypoints.openai.chat_completion.serving import OpenAIServingChat
    from vllm.logprobs import Logprob
    from vllm.v1.engine.logprobs import LogprobsProcessor
    from vllm.v1.outputs import LogprobsTensors

    from . import frontend, shares

    asking = dict(model="elara", messages=[{"role": "user", "content": "hi"}], stream=True, logprobs=True, top_logprobs=0)
    params = ChatCompletionRequest(**asking, gene_statistics=True, context_logprobs=True).to_sampling_params(64, {})
    check("gene_statistics reaches the engine", (params.extra_args or {}).get("gene_statistics") is True, str(params.extra_args))
    check("context_logprobs asks for prompt scores", params.prompt_logprobs == 0, str(params.prompt_logprobs))
    check("context_logprobs keeps the prefix cache", params.skip_reading_prefix_cache is False, str(params.skip_reading_prefix_cache))
    stock = ChatCompletionRequest(**asking).to_sampling_params(64, {})
    check("a stock request is unchanged", stock.prompt_logprobs is None and not (stock.extra_args or {}).get("gene_statistics"))
    silent = ChatCompletionRequest(model="elara", messages=asking["messages"], gene_statistics=True).to_sampling_params(64, {})
    check("gene_statistics without logprobs is ignored", not (silent.extra_args or {}).get("gene_statistics"))

    processor = LogprobsProcessor(
        tokenizer=None, cumulative_logprob=0.0, logprobs=[], prompt_logprobs=[None], num_prompt_logprobs=0, num_logprobs=0
    )
    processor._update_sample_logprobs(sliced)
    check("two tokens become two entries", len(processor.logprobs) == 2, str(len(processor.logprobs)))
    entry = processor.logprobs[0]
    carried = getattr(entry.get(frontend.GENES_KEY), "novaclaw_genes", None)
    check("an entry carries its genes", bool(carried) and carried[0][0] == 1, str(carried))
    check("the token itself is intact", 100 in entry and entry[100].logprob == -0.5 and entry[100].rank == 1, str(entry))
    check("no gene id is left among the tokens", all(key >= 0 or key == frontend.GENES_KEY for key in entry))

    ranks = torch.tensor([0, 0, 0, 1, 4])
    prompt = LogprobsTensors(torch.tensor([[0], [0], [0], [7], [8]]), torch.tensor([[0.0], [0.0], [0.0], [-1.25], [-2.5]]), ranks)
    processor._update_prompt_logprobs(prompt)
    scored = processor.pop_prompt_logprobs()
    check("only computed prompt tokens are kept", len(scored) == 3 and scored[0] is None and 7 in scored[1] and 8 in scored[2], str(scored))
    scores = frontend.context_scores(SimpleNamespace(prompt_logprobs=[None, {7: Logprob(-1.25, 1, "He")}, {8: Logprob(-2.5, 4, "llo")}]))
    check("context scores read token and logprob", scores == {"token": ["He", "llo"], "logprob": [-1.25, -2.5]}, str(scores))
    chunk = json.loads(frontend.context_chunk(scores, "chatcmpl-1", "elara")[len("data: "):])
    check("the context chunk is a chat chunk without choices", chunk["choices"] == [] and chunk["context_logprobs"] == scores and chunk["object"] == "chat.completion.chunk")
    check("a request without prompt scores sends no chunk", frontend.context_scores(SimpleNamespace(prompt_logprobs=None)) is None)

    serving = object.__new__(OpenAIServingChat)
    serving.return_tokens_as_token_ids = False
    carrier = Logprob(logprob=0.0, rank=None, decoded_token="")
    carrier.novaclaw_genes = [(1, 0.8), (3, 0.15), (0, 0.001)]
    step = {100: Logprob(-0.5, 1, "Hi"), frontend.GENES_KEY: carrier}
    frontend.GENE_NAMES.set(names)
    made = serving._create_chat_logprobs(token_ids=[100], top_logprobs=[step], tokenizer=None, num_output_top_logprobs=0)
    check("the gene carrier is taken out of the entry", frontend.GENES_KEY not in step)
    response = ChatCompletionStreamResponse(
        id="chatcmpl-1", model="elara", choices=[{"index": 0, "delta": {"content": "Hi"}, "logprobs": made}]
    )
    sent = json.loads(response.model_dump_json(exclude_unset=True))["choices"][0]["logprobs"]["content"][0]
    check("the reply carries gene pairs", sent.get("genes") == [[names[1], 204], [names[3], 38]], str(sent))
    check("the reply keeps token and logprob", sent.get("token") == "Hi" and sent.get("logprob") == -0.5, str(sent))
    frontend.GENE_NAMES.set(None)
    plain = serving._create_chat_logprobs(
        token_ids=[100], top_logprobs=[{100: Logprob(-0.5, 1, "Hi")}], tokenizer=None, num_output_top_logprobs=0
    )
    check("a stock reply has no genes", "genes" not in json.loads(plain.model_dump_json(exclude_unset=True))["content"][0])

    async def stream():
        request = ChatCompletionRequest(**asking, context_logprobs=True)

        async def results():
            yield SimpleNamespace(prompt_logprobs=[None, {7: Logprob(-1.25, 1, "He")}], outputs=[])
            yield SimpleNamespace(prompt_logprobs=[], outputs=[])

        async def stock(self, request, result_generator, request_id, model_name, conversation, tokenizer, request_metadata, **more):
            async for result in result_generator:
                yield "data: token\n\n"

        return [line async for line in frontend_stream(stock)(serving, request, results(), "chatcmpl-1", "elara", [], None, None)]

    lines = asyncio.run(stream())
    check("the context chunk comes before the first token", len(lines) == 3 and "context_logprobs" in lines[0] and lines[1] == "data: token\n\n", str(lines))


def frontend_stream(stock):
    from . import frontend

    holder = SimpleNamespace(OpenAIServingChat=type("Serving", (), {
        "_create_chat_logprobs": lambda self, token_ids, top_logprobs, tokenizer: None,
        "chat_completion_stream_generator": stock,
        "chat_completion_full_generator": lambda self, request: None,
    }))
    frontend.patch_serving(holder)
    return holder.OpenAIServingChat.chat_completion_stream_generator


def main():
    import torch

    from . import hooks, register

    register()
    import vllm.entrypoints.openai.chat_completion.serving  # noqa: F401
    import vllm.v1.engine.logprobs  # noqa: F401
    import vllm.v1.worker.gpu.model_runner as batch_runner_module
    import vllm.v1.worker.gpu_model_runner as runner_module

    expected = {
        "vllm.v1.worker.gpu_model_runner:patch_runner",
        "vllm.v1.worker.gpu.model_runner:patch_batch_runner",
        "vllm.v1.outputs:patch_outputs",
        "vllm.entrypoints.openai.chat_completion.protocol:patch_protocol",
        "vllm.v1.engine.logprobs:patch_logprobs",
        "vllm.entrypoints.openai.chat_completion.serving:patch_serving",
    }
    check("every hook fits this vLLM", expected <= set(hooks.APPLIED) and not hooks.FAILED, json.dumps({"applied": hooks.APPLIED, "failed": hooks.FAILED}))
    fields = getattr(runner_module.ExecuteModelState, "_fields", ())
    check("the runner still hands sample_hidden_states to sample_tokens", "sample_hidden_states" in fields, str(fields))
    import inspect

    sample_arguments = list(inspect.signature(batch_runner_module.GPUModelRunner.sample).parameters)[:3]
    check("the batch runner samples from hidden states and an input batch", sample_arguments == ["self", "hidden_states", "input_batch"], str(sample_arguments))
    names = ["identity", "shell", "coding", "diary", "tastes"]
    folder = probe_folder(torch, 16, names)
    try:
        sliced = engine_checks(torch, folder, names)
        batch_runner_checks(torch, folder, batch_runner_module)
        frontend_checks(torch, folder, names, sliced)
    except Exception as error:
        import traceback

        FAILURES.append(f"the check itself raised {type(error).__name__}: {error} | {traceback.format_exc()[-900:]}")
    import vllm

    print(json.dumps({"event": "vllm-mod-check", "vllm": vllm.__version__, "passed": len(PASSED), "failed": FAILURES}))
    sys.exit(1 if FAILURES else 0)


if __name__ == "__main__":
    main()
