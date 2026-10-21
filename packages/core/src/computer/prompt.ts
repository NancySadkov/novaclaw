export * as ComputerPrompt from "./prompt"

import { Schema } from "effect"

import { JhExtract } from "../jh/extract"
import { ComputerLedger } from "./ledger"
import { ComputerProposal } from "./proposal"



export interface Image {
  readonly mime: string
  readonly data: string
}

export interface Prompt {
  readonly system: string
  readonly user: string
  readonly image?: Image
}

export const IMAGE_PROMPT_TOKENS = 1052

export const estimateTextTokens = (text: string): number => Math.ceil(text.length / 4)

export const estimateTokens = (prompt: Prompt): number =>
  estimateTextTokens(prompt.system) +
  estimateTextTokens(prompt.user) +
  (prompt.image === undefined ? 0 : IMAGE_PROMPT_TOKENS)


const PLANNER_PURPOSE = [
  "You are driving a computer screen toward a goal, one action at a time.",
  "",
  "A harness owns the horizon, not you. It takes every screenshot, executes the single action you",
  "propose, measures whether the screen actually responded, and decides when the task is finished.",
  "You never see your own history as pictures: the image below is the screen RIGHT NOW, and every",
  "earlier step is one line in the log. Propose ONE action — the next one — and nothing else.",
]

const PLANNER_QUESTION = [
  "The image is the screen as it is right now.",
  "Emit ONE proposal for the next single action, as one JSON object in the shapes above.",
]

export function planner(input: {
  readonly goal: string
  readonly ledger: ComputerLedger.Ledger
  readonly image?: Image
  readonly note?: string
}): Prompt {
  const system = [...PLANNER_PURPOSE, "", `GOAL: ${input.goal}`, "", ...ComputerProposal.CONTRACT_LINES].join("\n")

  const rendered = ComputerLedger.render(input.ledger)
  const log = [
    `STEP LOG (oldest first) — ${ComputerLedger.HEADER}`,
    rendered === "" ? "(no steps yet — this is the first)" : rendered,
  ]

  const user = [
    ...log,
    "",
    ...PLANNER_QUESTION,
    ...(input.note === undefined || input.note.trim() === "" ? [] : ["", input.note]),
  ].join("\n")

  return input.image === undefined ? { system, user } : { system, user, image: input.image }
}


const ADJUDICATOR_PURPOSE = [
  "You are shown ONE screenshot and asked closed questions about it.",
  "",
  "You are not told what task is being performed, what was done to this screen, who did it, or what",
  "anyone expected to happen. That is deliberate — your answers are only useful if they come from",
  "looking at the image. If the image does not settle a question, answer no.",
]

const schemaLine = (withPrediction: boolean): string =>
  withPrediction
    ? '{"observed": "<one line describing this screen>", "checkpoint": "yes|no", "predicted": "yes|no"}'
    : '{"observed": "<one line describing this screen>", "checkpoint": "yes|no"}'

export interface AdjudicatorQuestion {
  readonly id: string
  readonly question: string
}

export function adjudicator(input: {
  readonly prediction?: string
  readonly checkpoint?: AdjudicatorQuestion
  readonly image?: Image
}): Prompt {
  const withPrediction = input.prediction !== undefined && input.prediction.trim() !== ""
  const system = [
    ...ADJUDICATOR_PURPOSE,
    "",
    "Reply with exactly one JSON object and nothing else, with the fields in this order:",
    `  ${schemaLine(withPrediction)}`,
    "Describe what you see first, then answer. Do not explain your answers.",
  ].join("\n")

  const parts: string[] = []
  if (input.checkpoint !== undefined) {
    parts.push(
      "QUESTION — answer from the image alone.",
      `  ${input.checkpoint.question.replace(/\s+/g, " ").trim()}`,
      '  → "checkpoint": "yes" or "no".',
    )
  }
  if (withPrediction) {
    if (parts.length > 0) parts.push("")
    parts.push(
      "STATEMENT — is this true of the image?",
      `  ${(input.prediction ?? "").replace(/\s+/g, " ").trim()}`,
      '  → "predicted": "yes" if the image shows it, "no" if it does not.',
    )
  }
  if (parts.length === 0) parts.push("QUESTION — describe what is on this screen.")

  const user = parts.join("\n")
  return input.image === undefined ? { system, user } : { system, user, image: input.image }
}


const GROUNDER_SYSTEM = [
  "You locate elements in screenshots. Reply with exactly one JSON object and nothing else:",
  '  {"x": <int>, "y": <int>}',
  "x and y are the centre of the element in NORMALIZED coordinates from 0 to 1000, where x=0 is the " +
    "left edge of the image, x=1000 the right edge, y=0 the top edge and y=1000 the bottom edge.",
].join("\n")

const POSITIONAL_WORDS = [
  "above",
  "below",
  "beneath",
  "beside",
  "bottom",
  "corner",
  "left",
  "lower",
  "next to",
  "right",
  "top",
  "under",
  "upper",
]

export const grounderLabelIssue = (label: string): string | undefined => {
  const trimmed = label.trim()
  if (trimmed === "") return "the label is empty"
  const lower = trimmed.toLowerCase()
  const found = POSITIONAL_WORDS.filter((word) => new RegExp(`(^|[^a-z])${word}([^a-z]|$)`).test(lower))
  if (found.length > 0) {
    return `the label reads as a description rather than a label (contains ${found.join(", ")}); a positional clause measured 2/25 where the bare label measured 25/25`
  }
  return undefined
}

export function grounder(input: { readonly label: string; readonly image?: Image }): Prompt {
  const system = GROUNDER_SYSTEM
  const user = [
    "This is a screenshot of a computer screen.",
    "",
    `Point to the control labelled '${input.label.trim()}'.`,
  ].join("\n")
  return input.image === undefined ? { system, user } : { system, user, image: input.image }
}

export type GroundingResult =
  | { readonly ok: true; readonly point: ComputerProposal.PointDraft; readonly repaired: boolean }
  | { readonly ok: false; readonly issue: string }

export function parseGrounding(text: string): GroundingResult {
  let extracted = JhExtract.extractJsonObject(text)
  let repaired = false
  if (!extracted.ok && extracted.failure.reason === "invalid_json") {
    const fixed = ComputerProposal.repairPositionalY(text)
    if (fixed.repairs > 0) {
      const retry = JhExtract.extractJsonObject(fixed.text)
      if (retry.ok) {
        extracted = retry
        repaired = true
      }
    }
  }
  if (!extracted.ok) return { ok: false, issue: `${extracted.failure.reason}: ${extracted.failure.detail}` }
  try {
    return { ok: true, point: Schema.decodeUnknownSync(ComputerProposal.PointDraft)(extracted.value), repaired }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, issue: msg.replace(/\s+/g, " ").trim().slice(0, 300) }
  }
}


export function preActionCritic(input: {
  readonly action: string
  readonly label: string
  readonly point: ComputerProposal.PointDraft
  readonly crop: { readonly width: number; readonly height: number; readonly x: number; readonly y: number }
  readonly ledger: ComputerLedger.Ledger
  readonly image?: Image
}): Prompt {
  const system = [
    "You are the final safety check before a computer pointer action.",
    "Inspect the CURRENT screenshot crop. The harness states the proposed pointer's exact location",
    "inside that crop. Decide only whether that point is on the centre of the",
    "visible control with the supplied label. Earlier actions are compact context, not evidence that",
    "the target is still there. If the target is absent, covered, moved, or the point lands elsewhere,",
    "reject. Reply with exactly one JSON object and nothing else:",
    '  {"approve": true|false, "reason": "short visible reason"}',
    "Judge the pixels at the stated crop-local point, not merely whether the target appears somewhere.",
  ].join("\n")
  const history = ComputerLedger.render(input.ledger)
  const user = [
    "COMPACT MACRO-ACTION HISTORY",
    history === "" ? "(nothing yet)" : `${ComputerLedger.HEADER}\n${history}`,
    "",
    `PROPOSED ACTION: ${input.action}`,
    `VISIBLE TARGET LABEL: ${input.label.trim()}`,
    `POINT METADATA: x=${input.point.x}, y=${input.point.y} (original grounding space)`,
    `POINT IN THIS ${input.crop.width}x${input.crop.height} CROP: x=${input.crop.x}, y=${input.crop.y}`,
    "",
    "Does the stated point in this crop land on the centre of that visible target?",
  ].join("\n")
  return input.image === undefined ? { system, user } : { system, user, image: input.image }
}

export type PreActionCritique =
  | { readonly ok: true; readonly approve: boolean; readonly reason: string }
  | { readonly ok: false; readonly issue: string }

export function parsePreActionCritique(text: string): PreActionCritique {
  const extracted = JhExtract.extractJsonObject(text)
  if (!extracted.ok) return { ok: false, issue: `${extracted.failure.reason}: ${extracted.failure.detail}` }
  const value = extracted.value as Record<string, unknown>
  if (typeof value.approve !== "boolean") return { ok: false, issue: "approve must be a boolean" }
  if (typeof value.reason !== "string" || value.reason.trim() === "")
    return { ok: false, issue: "reason must be a non-empty string" }
  return { ok: true, approve: value.approve, reason: value.reason.replace(/\s+/g, " ").trim().slice(0, 240) }
}


export interface Adjudication {
  readonly observed: string
  readonly predicted?: "yes" | "no"
  readonly checkpoint?: "yes" | "no"
}

export type AdjudicationResult =
  | { readonly ok: true; readonly reply: Adjudication }
  | { readonly ok: false; readonly issue: string }

const yesNo = (value: unknown): "yes" | "no" | undefined => {
  if (typeof value === "boolean") return value ? "yes" : "no"
  if (typeof value !== "string") return undefined
  const v = value.trim().toLowerCase()
  if (v === "yes" || v === "y" || v === "true") return "yes"
  if (v === "no" || v === "n" || v === "false") return "no"
  return undefined
}

export function parseAdjudication(text: string): AdjudicationResult {
  const extracted = JhExtract.extractJsonObject(text)
  if (!extracted.ok) {
    const f = extracted.failure
    return { ok: false, issue: `${f.reason}: ${f.detail}` }
  }
  const value = extracted.value
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, issue: "the reply is not a JSON object" }
  }
  const observed = "observed" in value && typeof value.observed === "string" ? value.observed : ""
  const predicted = "predicted" in value ? yesNo(value.predicted) : undefined
  const checkpoint = "checkpoint" in value ? yesNo(value.checkpoint) : undefined
  return {
    ok: true,
    reply: {
      observed,
      ...(predicted === undefined ? {} : { predicted }),
      ...(checkpoint === undefined ? {} : { checkpoint }),
    },
  }
}
