export * as ComputerProposal from "./proposal"

import { Schema } from "effect"
import { isRecord } from "@novaclaw/schema/record"
import { JhExtract } from "../jh/extract"



export const ACTION_KINDS = ["move", "click", "double_click", "type", "type_submit", "key", "scroll"] as const
export type ActionKind = (typeof ACTION_KINDS)[number]

export const POINTER_KINDS = ["move", "click", "double_click"] as const
export type PointerKind = (typeof POINTER_KINDS)[number]

export const HARNESS_OWNED_KINDS = ["screenshot", "cursor"] as const

export const isActionKind = (kind: string): kind is ActionKind => (ACTION_KINDS as ReadonlyArray<string>).includes(kind)

export const isPointerKind = (kind: string): kind is PointerKind =>
  (POINTER_KINDS as ReadonlyArray<string>).includes(kind)

const REQUIRED_PAYLOAD: Partial<Record<ActionKind, ReadonlyArray<"text" | "keys" | "direction" | "amount">>> = {
  type: ["text"],
  type_submit: ["text"],
  key: ["keys"],
  scroll: ["direction", "amount"],
}


export interface PointDraft {
  readonly x: number
  readonly y: number
}
export const PointDraft = Schema.Struct({ x: Schema.Number, y: Schema.Number })

export interface RegionDraft {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
export const RegionDraft = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
})

export interface ActionDraft {
  readonly kind?: string | null
  readonly target?: string | null
  readonly point?: PointDraft | null
  readonly button?: string | null
  readonly text?: string | null
  readonly keys?: string | null
  readonly direction?: string | null
  readonly amount?: number | null
}
export const ActionDraft = Schema.Struct({
  kind: Schema.optional(Schema.NullOr(Schema.String)),
  target: Schema.optional(Schema.NullOr(Schema.String)),
  point: Schema.optional(Schema.NullOr(PointDraft)),
  button: Schema.optional(Schema.NullOr(Schema.String)),
  text: Schema.optional(Schema.NullOr(Schema.String)),
  keys: Schema.optional(Schema.NullOr(Schema.String)),
  direction: Schema.optional(Schema.NullOr(Schema.String)),
  amount: Schema.optional(Schema.NullOr(Schema.Number)),
})

export interface ProposalDraft {
  readonly observation?: string | null
  readonly action?: ActionDraft | null
  readonly expect?: string | null
  readonly watch?: RegionDraft | null
  readonly abstain?: boolean | null
  readonly reason?: string | null
  readonly claim_done?: boolean | null
  readonly evidence?: string | null
}
export const ProposalDraft = Schema.Struct({
  observation: Schema.optional(Schema.NullOr(Schema.String)),
  action: Schema.optional(Schema.NullOr(ActionDraft)),
  expect: Schema.optional(Schema.NullOr(Schema.String)),
  watch: Schema.optional(Schema.NullOr(RegionDraft)),
  abstain: Schema.optional(Schema.NullOr(Schema.Boolean)),
  reason: Schema.optional(Schema.NullOr(Schema.String)),
  claim_done: Schema.optional(Schema.NullOr(Schema.Boolean)),
  evidence: Schema.optional(Schema.NullOr(Schema.String)),
})


const numeric = (v: unknown): unknown => {
  if (typeof v !== "string") return v
  const trimmed = v.trim()
  if (trimmed === "") return v
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : v
}

const coercePoint = (v: unknown): unknown => {
  if (Array.isArray(v) && v.length === 2) return { x: numeric(v[0]), y: numeric(v[1]) }
  if (!isRecord(v)) return v
  return { ...v, ...(v.x === undefined ? {} : { x: numeric(v.x) }), ...(v.y === undefined ? {} : { y: numeric(v.y) }) }
}

const coerceRegion = (v: unknown): unknown => {
  if (typeof v === "string") {
    const parts = v.split(",").map((p) => p.trim())
    if (parts.length !== 4) return v
    const [x, y, width, height] = parts.map(numeric)
    return { x, y, width, height }
  }
  if (Array.isArray(v) && v.length === 4) {
    const [x, y, width, height] = v.map(numeric)
    return { x, y, width, height }
  }
  if (!isRecord(v)) return v
  const out: Record<string, unknown> = { ...v }
  if (out.width === undefined && out.w !== undefined) out.width = out.w
  if (out.height === undefined && out.h !== undefined) out.height = out.h
  for (const key of ["x", "y", "width", "height"]) if (out[key] !== undefined) out[key] = numeric(out[key])
  return out
}

const coerceFlag = (v: unknown): { readonly flag: unknown; readonly displaced?: string } => {
  if (typeof v !== "string") return { flag: v }
  const normalized = v.trim().toLowerCase()
  if (normalized === "true" || normalized === "yes") return { flag: true }
  if (normalized === "false" || normalized === "no") return { flag: false }
  if (normalized === "") return { flag: v }
  return { flag: true, displaced: v }
}

export function coerceProposalShape(value: unknown): unknown {
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = { ...value }

  if (typeof out.action === "string") out.action = { kind: out.action }
  if (isRecord(out.action)) {
    const action: Record<string, unknown> = { ...out.action }
    if (action.kind == null && typeof action.action === "string") action.kind = action.action
    if (action.kind == null && typeof action.type === "string") action.kind = action.type
    for (const key of ["target", "button", "text", "keys", "direction", "amount"]) {
      if (action[key] == null && out[key] != null) action[key] = out[key]
    }
    if (action.amount !== undefined) action.amount = numeric(action.amount)
    const flatOnAction = action.x != null && action.y != null ? { x: action.x, y: action.y } : undefined
    const flatOnRoot = out.x != null && out.y != null ? { x: out.x, y: out.y } : undefined
    const point = action.point ?? flatOnAction ?? flatOnRoot
    if (point !== undefined && point !== null) action.point = coercePoint(point)
    if (out.watch == null && out.region == null) {
      const nested = action.watch ?? action.region
      if (nested !== undefined && nested !== null) out.watch = nested
    }
    out.action = action
  }

  if (out.expect == null && typeof out.expected === "string") out.expect = out.expected

  const watch = out.watch ?? out.region
  if (watch !== undefined && watch !== null) out.watch = coerceRegion(watch)

  if (out.abstain !== undefined) {
    const { flag, displaced } = coerceFlag(out.abstain)
    out.abstain = flag
    if (displaced !== undefined && out.reason == null) out.reason = displaced
  }
  if (out.claim_done !== undefined) {
    const { flag, displaced } = coerceFlag(out.claim_done)
    out.claim_done = flag
    if (displaced !== undefined && out.evidence == null) out.evidence = displaced
  }

  return out
}


export type IssueCode =
  | "no_proposal"
  /** More than one is. */
  | "ambiguous_shape"
  /** An act with no prediction — nothing for rung 2 to adjudicate. */
  | "missing_expect"
  /** An act with no `observation` line (warning: it costs prompt quality, not verifiability). */
  | "missing_observation"
  | "unknown_action_kind"
  /** `screenshot` / `cursor` — the harness owns capture. */
  | "harness_owned_action"
  /** A pointer action with no visible label for the split grounder. */
  | "pointer_missing_target"
  /** Planner-authored coordinates/watch would bypass the measured split path. */
  | "planner_grounding_fields"
  /** The kind's payload field is absent, so no action can be built at all. */
  | "missing_action_payload"
  | "abstain_missing_reason"
  | "claim_done_missing_evidence"

export interface StructuralIssue {
  readonly severity: "error" | "warning"
  readonly code: IssueCode
  readonly path: string
  readonly detail?: string
}

const blank = (v: string | null | undefined): boolean => v == null || v.trim() === ""

export function structuralIssues(draft: ProposalDraft): ReadonlyArray<StructuralIssue> {
  const issues: StructuralIssue[] = []
  const acting = draft.action != null
  const abstaining = draft.abstain === true
  const claiming = draft.claim_done === true
  const shapes = [acting, abstaining, claiming].filter(Boolean).length

  if (shapes === 0) {
    issues.push({
      severity: "error",
      code: "no_proposal",
      path: "",
      detail: "expected one of `action` + `expect`, `abstain` + `reason`, or `claim_done` + `evidence`",
    })
  }
  if (shapes > 1) {
    issues.push({
      severity: "error",
      code: "ambiguous_shape",
      path: "",
      detail: [acting && "action", abstaining && "abstain", claiming && "claim_done"].filter(Boolean).join(" + "),
    })
  }

  if (abstaining && blank(draft.reason)) {
    issues.push({ severity: "warning", code: "abstain_missing_reason", path: "reason" })
  }
  if (claiming && blank(draft.evidence)) {
    issues.push({ severity: "warning", code: "claim_done_missing_evidence", path: "evidence" })
  }

  const action = draft.action
  if (action == null) return issues

  const kind = typeof action.kind === "string" ? action.kind.trim() : ""

  if (blank(draft.expect)) {
    issues.push({
      severity: "error",
      code: "missing_expect",
      path: "expect",
      detail: "an action with no prediction cannot be adjudicated, so the step produces no evidence",
    })
  }
  if (blank(draft.observation)) {
    issues.push({ severity: "warning", code: "missing_observation", path: "observation" })
  }

  if ((HARNESS_OWNED_KINDS as ReadonlyArray<string>).includes(kind)) {
    issues.push({
      severity: "error",
      code: "harness_owned_action",
      path: "action.kind",
      detail: kind,
    })
    return issues
  }
  if (!isActionKind(kind)) {
    issues.push({
      severity: "error",
      code: "unknown_action_kind",
      path: "action.kind",
      detail: kind === "" ? "(absent)" : kind,
    })
    return issues
  }

  for (const field of REQUIRED_PAYLOAD[kind] ?? []) {
    if (action[field] == null) {
      issues.push({ severity: "error", code: "missing_action_payload", path: `action.${field}`, detail: kind })
    }
  }

  if (!isPointerKind(kind)) return issues

  if (blank(action.target)) {
    issues.push({ severity: "error", code: "pointer_missing_target", path: "action.target", detail: kind })
  }
  if (action.point != null || draft.watch != null) {
    issues.push({
      severity: "error",
      code: "planner_grounding_fields",
      path: action.point != null ? "action.point" : "watch",
      detail: "the blind grounder owns the point and the harness owns its watch region",
    })
  }

  return issues
}

export const errorsOf = (issues: ReadonlyArray<StructuralIssue>): ReadonlyArray<StructuralIssue> =>
  issues.filter((i) => i.severity === "error")


export type ParseResult =
  | { readonly ok: true; readonly draft: ProposalDraft; readonly repairs?: ReadonlyArray<RepairKind> }
  | { readonly ok: false; readonly issue: string }

export type RepairKind = "positional_y"

const POSITIONAL_Y = /\{\s*"x"\s*:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\}/y

export function repairPositionalY(text: string): { readonly text: string; readonly repairs: number } {
  let out = ""
  let last = 0
  let repairs = 0
  let inString = false
  let escape = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escape) escape = false
      else if (ch === "\\") escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch !== "{") continue
    POSITIONAL_Y.lastIndex = i
    const match = POSITIONAL_Y.exec(text)
    if (match === null) continue
    out += `${text.slice(last, i)}{"x": ${match[1]}, "y": ${match[2]}}`
    last = i + match[0].length
    i = last - 1
    repairs += 1
  }
  return { text: repairs === 0 ? text : out + text.slice(last), repairs }
}

export function parseProposal(text: string): ParseResult {
  const first = JhExtract.extractJsonObject(text)
  let extracted = first
  const repairs: RepairKind[] = []
  if (!first.ok && first.failure.reason === "invalid_json") {
    const repaired = repairPositionalY(text)
    if (repaired.repairs > 0) {
      const retry = JhExtract.extractJsonObject(repaired.text)
      if (retry.ok) {
        extracted = retry
        repairs.push("positional_y")
      }
    }
  }
  if (!extracted.ok) {
    const f = extracted.failure
    const parts = [`${f.reason}: ${f.detail}`]
    if (f.position !== undefined) parts.push(`near position ${f.position}`)
    if (f.snippet) parts.push(`context: ${f.snippet}`)
    if (f.cause) parts.push(`likely cause: ${f.cause}`)
    return { ok: false, issue: parts.join(" — ") }
  }
  try {
    const draft = Schema.decodeUnknownSync(ProposalDraft)(coerceProposalShape(extracted.value))
    return repairs.length === 0 ? { ok: true, draft } : { ok: true, draft, repairs }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, issue: msg.replace(/\s+/g, " ").trim().slice(0, 300) }
  }
}


export const CONTRACT_LINES: ReadonlyArray<string> = [
  "Emit EXACTLY ONE ```json object. It must be one of these three shapes and nothing else:",
  '  ACT     {"observation": "<one line: what is on this screen>", "action": {"kind": "...", ...},',
  '           "expect": "<one short sentence: what the screen will look like AFTER this action>"}',
  '  ABSTAIN {"abstain": true, "reason": "<why you cannot act — e.g. the target is not visible>"}',
  '  DONE    {"claim_done": true, "evidence": "<what on this screen shows the task is finished>"}',
  "",
  `action.kind is one of: ${ACTION_KINDS.join(" | ")}. The harness takes the screenshots — never ask for one.`,
  '  move | click | double_click → "target": "<the control\'s visible LABEL, nothing else>"',
  '                                  (click also takes "button")',
  '  type → "text"      type_submit → "text"      key → "keys"      scroll → "direction" + "amount"',
  "  type_submit types the text and presses Return as ONE semantic action.",
  "",
  "`expect` is REQUIRED on every action. It is checked against the next screenshot by a separate",
  "reader who is shown only that screenshot and your sentence — so write what will be VISIBLE, not",
  "what you intended. A prediction that cannot be seen cannot be confirmed.",
  "",
  `For ${POINTER_KINDS.join(" / ")}, never emit a point, coordinates, or watch region. The harness`,
  "grounds the visible label in a separate blind call and derives the watched pixels itself.",
  "",
  "Abstaining is a legal, correct answer. If you cannot see the target, say so — a wrong click costs",
  "more than a skipped turn.",
]

const MESSAGE: Record<IssueCode, string> = {
  no_proposal: "the reply is not one of the three legal shapes",
  ambiguous_shape:
    "the reply mixes two shapes — emit ONE. A `claim_done` is judged against the screen as it is NOW, so it cannot ride along with an action that has not happened yet",
  missing_expect: "`expect` is missing: every action must predict what the screen will look like afterwards",
  missing_observation: "`observation` is missing: describe what you see before deciding what to do",
  unknown_action_kind: `not an action this harness can perform — use one of: ${ACTION_KINDS.join(" | ")}`,
  harness_owned_action: "the harness takes the screenshots; propose an action that changes the screen",
  pointer_missing_target: "this pointer action needs `action.target`: the control's visible label and nothing else",
  planner_grounding_fields:
    "do not emit coordinates or a watch region — the harness uses a separate blind grounder and derives the watched pixels",
  missing_action_payload: "this action kind needs that field",
  abstain_missing_reason: "say WHY you are abstaining — the reason is what the next step is planned from",
  claim_done_missing_evidence: "say what on the screen shows the task is finished",
}

export const describeIssue = (issue: StructuralIssue): string => {
  const where = issue.path === "" ? "" : issue.path
  const detail = issue.detail === undefined ? "" : ` (${issue.detail})`
  return `${where}${detail}${where === "" && detail === "" ? "" : ": "}${MESSAGE[issue.code]}`
}

export function repairPrompt(input: {
  readonly parseFailure?: string
  readonly issues?: ReadonlyArray<StructuralIssue>
}): string {
  const issues = input.issues ?? []
  const errors = errorsOf(issues)
  const warnings = issues.filter((i) => i.severity === "warning")
  if (input.parseFailure === undefined && errors.length === 0) return ""

  const lines: string[] = ["The harness REJECTED your last reply."]
  if (input.parseFailure !== undefined) {
    lines.push(`  - it could not be read as JSON — ${input.parseFailure}`)
  }
  for (const issue of errors) lines.push(`  - ${describeIssue(issue)}`)
  if (errors.length > 0 && warnings.length > 0) lines.push("Also worth fixing while you are here:")
  for (const issue of warnings) lines.push(`  - ${describeIssue(issue)}`)
  lines.push("", "Re-emit the WHOLE proposal, corrected.", "", ...CONTRACT_LINES)
  return lines.join("\n")
}
