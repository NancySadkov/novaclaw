/*
 * GeneStatistics: which genes of a colleague's genome contributed to each token it wrote.
 *
 * WHAT THE MODEL SERVER MUST PROVIDE
 *
 * NovaClaw cannot work this out; only the server that holds the trained adapter can. Stock vLLM has no
 * notion of a gene; the vLLM mod that ships with the training pipeline
 * (src/train/pipelines/qwen3.8-27b-24gb/box/vllm_mod) does the two things a server must do.
 *
 * 1. Accept, in a chat-completions request (next to the standard "logprobs": true, which Statistics
 *    always sends because the pairs ride on the log-probability entries):
 *        "gene_statistics": true
 * 2. Add to every streamed entry of choices[0].logprobs.content[]:
 *        "genes": [["<gene_name>", <fp8>], ...]
 *    One pair per gene that contributed to this token, strongest first. <gene_name> is a gene's "name"
 *    in the adapter's gene map (genemap.json beside the adapter, format novaclaw.genemap/1, written by
 *    the linker: src/genome/gene-map.ts). The map lists exactly the genes that were switched on when
 *    the adapter was trained, so any genome with any set of active genes works. <fp8> is the gene's
 *    share of this token as an unsigned 8-bit number: 0 is none, 255 is all of it. The shares of one
 *    token need not add up to 255: what is left belongs to the base model. Genes with a share of 0 are
 *    left out; a token no gene touched has "genes": [].
 *
 * How the server gets the shares is its own business and can improve without touching NovaClaw. The
 * shipped mod reads them from a gene probe: after training, the trainer runs a sample of each gene's
 * own training lines through the adapted model, keeps the state the model is in just before it writes
 * each learned token, and fits a small linear classifier that tells the genes apart from that state
 * (geneprobe.safetensors beside the adapter, with its held-out accuracy in geneprobe.json). While the
 * colleague writes, the server applies the probe to the same state and sends the probabilities as
 * shares. The probe has one more class, named "_base" (never a gene's name: a gene id starts with a
 * letter), fitted on everyday text no gene teaches, so a pair ["_base", <fp8>] is the share of a
 * token that looks like none of the genes. That is recognition, not causation: it says which gene's
 * training text, or none, this moment most resembles to the adapted model.
 * Whether a gene truly caused a token takes retraining without it (doc/lora-attribution.md). A server that ignores the field makes Statistics inert: the switch stays
 * on, nothing is recorded, and the user is told once on their next prompt (UNSUPPORTED_NOTICE).
 *
 * HOW THE REST OF NOVACLAW USES THIS MODULE
 *
 * Everything here is pure. TokenTrace stores the pairs per token; `totalsOf` adds them up over any
 * span of tokens (one reasoning block, one reply, a whole chat): a gene's total is the sum of its
 * shares, so 1 means one whole token's worth. That is what the training export writes per item and
 * what a later bisection of a gene reads.
 */
export * as GeneStatistics from "./gene-statistics"

import type { TokenScores } from "@novaclaw/llm"

export const REQUEST_BODY = { logprobs: true, top_logprobs: 0, gene_statistics: true } as const
export const FP8_MAX = 255

export interface Officer {
  readonly geneStatistics?: boolean | undefined
}

export const on = (officer: Officer | undefined): boolean => officer?.geneStatistics === true

export type Totals = ReadonlyArray<readonly [gene: string, weight: number]>

const rounded = (value: number): number => Math.round(value * 10000) / 10000

export const totalsOf = (scores: ReadonlyArray<Pick<TokenScores.Scores, "genes" | "token">>): Totals | undefined => {
  const sums = new Map<string, number>()
  let reported = false
  for (const each of scores) {
    if (each.genes === undefined) continue
    reported = true
    for (const pairs of each.genes)
      for (const [gene, fp8] of pairs) sums.set(gene, (sums.get(gene) ?? 0) + Math.max(0, Math.min(FP8_MAX, fp8)) / FP8_MAX)
  }
  if (!reported) return undefined
  return [...sums]
    .map(([gene, sum]) => [gene, rounded(sum)] as const)
    .filter(([, weight]) => weight > 0)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
}

export const reported = (scores: ReadonlyArray<Pick<TokenScores.Scores, "genes">>): boolean =>
  scores.some((each) => each.genes !== undefined)

export const UNSUPPORTED_NOTICE = (modelName: string): string =>
  `⚠️ Genome statistics are switched on for this colleague, but ${modelName} sent no gene contributions with its tokens, so nothing is recorded. ` +
  "Either the model server does not answer \"gene_statistics\": true, or this colleague's adapter was trained before gene probes existed. " +
  "The setting stays on and starts working by itself once both are in place: the probe is made at the next training."
