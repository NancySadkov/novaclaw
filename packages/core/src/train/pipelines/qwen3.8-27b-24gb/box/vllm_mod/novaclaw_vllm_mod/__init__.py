"""
NovaClaw's vLLM mod: two things stock vLLM does not serve.

1. Gene shares.  A chat request with "logprobs": true and "gene_statistics": true gets, on every
   entry of choices[0].logprobs.content[], "genes": [["<gene name>", <fp8 0..255>], ...]: which genes
   of the adapter's genome this token most resembles, strongest first.  The shares come from a
   linear probe the trainer leaves beside the adapter (geneprobe.safetensors + geneprobe.json), read
   on the state the model is about to turn into the token.  An adapter without a probe, or the base
   model, gets no "genes" at all.

2. Context scores.  A chat request with "context_logprobs": true gets, before its first generated
   token, one stream chunk with "choices": [] and
       "context_logprobs": {"token": [...], "logprob": [...]}
   for the prompt tokens the server had to compute for this request, which are the ones new since
   its prefix cache.  Unlike stock "prompt_logprobs" it streams and keeps the prefix cache on.

It is a vLLM general plugin: it edits no vLLM file.  It is found through the entry point in
novaclaw_vllm_mod-1.dist-info when this folder is on PYTHONPATH, loads in every vLLM process, and
wraps a handful of methods when their modules are imported.  Every wrapper falls back to what stock
vLLM would have done if anything inside it raises, so a mistake here costs the extra fields, never a
reply.  NOVACLAW_VLLM_MOD=0 switches the whole mod off.

Written against vLLM 0.28.1rc1 (d61b6e187).  The methods it wraps are named in engine.py and
frontend.py; check.py reports any that a newer vLLM no longer has.
"""

import os

REGISTERED = False


def enabled():
    return os.environ.get("NOVACLAW_VLLM_MOD", "1") != "0"


def register():
    global REGISTERED
    if REGISTERED or not enabled():
        return
    REGISTERED = True
    from . import engine, frontend

    engine.install()
    frontend.install()
