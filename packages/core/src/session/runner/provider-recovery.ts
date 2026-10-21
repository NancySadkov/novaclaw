export * as ProviderRecovery from "./provider-recovery"

import type { LLMError } from "@novaclaw/llm"
import type { ModelV2 } from "../../model"
import { ModelTaxonomy } from "../../model-taxonomy"

export const BASE_DELAY_MS = 5_000
export const MAX_DELAY_MS = 30 * 60_000

export const RATE_LIMIT_MIN_DELAY_MS = 60_000

export const MAX_JITTER_FRACTION = 0.25

export interface Entry {
  readonly failures: number
  readonly next: number
  readonly reason?: string
  readonly recoveredAt?: number
  readonly holdUntil?: number
  readonly refusal?: true
  readonly servedAt?: number
}

export type Fault = "outage" | "refusal"

type FailureReason = LLMError["reason"]

export const faultOf = (reason: FailureReason | undefined): Fault =>
  reason?._tag === "InvalidRequest" || reason?._tag === "ContentPolicy" ? "refusal" : "outage"

export const SUBSTITUTE_HOLD_MAX_MS = 3_600_000

export const holdMsFor = (failures: number): number =>
  Math.min(SUBSTITUTE_HOLD_MAX_MS, 2 * delayMs(Math.max(1, Math.floor(failures))))

export const MAX_REASON_CHARS = 160

export const isRateLimit = (httpStatus: number | undefined): boolean => httpStatus === 429 || httpStatus === 503

/**
 * A throttling answer is not a transient outage: retrying it in five seconds is what turns a rate
 * limit into a ban. The floor and the jitter both existed and neither had a caller, so every failure
 * -- including a 429 -- drew the plain doubling delay with no spread between sessions.
 */
export const throttled = (reason: FailureReason | undefined): boolean =>
  reason?._tag === "RateLimit" || reason?._tag === "QuotaExceeded"

export const retryOptions = (reason: FailureReason | undefined, random: number): RecordOptions => ({
  jitter: random,
  ...(throttled(reason) ? { minDelayMs: RATE_LIMIT_MIN_DELAY_MS } : {}),
})

export const boundedReason = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined
  const line = value.replace(/\s+/g, " ").trim()
  if (line === "") return undefined
  return line.length > MAX_REASON_CHARS ? `${line.slice(0, MAX_REASON_CHARS - 1)}…` : line
}

export type State = Readonly<Record<string, Entry>>

export const key = (ref: { readonly providerID: string; readonly id: string }) => `${ref.providerID}/${ref.id}`

export const delayMs = (failures: number): number =>
  Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(30, Math.max(0, Math.floor(failures) - 1)))

export const jitteredDelayMs = (failures: number, random: number): number => {
  const base = delayMs(failures)
  const spread = Math.min(Math.max(random, 0), 1) * MAX_JITTER_FRACTION
  return Math.min(MAX_DELAY_MS, Math.round(base * (1 + spread)))
}

export const decode = (value: unknown): State => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {}
  const result: Record<string, Entry> = {}
  for (const [id, candidate] of Object.entries(value)) {
    if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) continue
    const record = candidate as {
      failures?: unknown
      recoveredAt?: unknown
      holdUntil?: unknown
      servedAt?: unknown
      refusal?: unknown
    }
    const failures = record.failures
    const next = (candidate as { next?: unknown }).next
    if (!Number.isInteger(failures) || (failures as number) < 1 || typeof next !== "number" || !Number.isFinite(next))
      continue
    const reason = boundedReason((candidate as { reason?: unknown }).reason)
    const stamp = (field: "recoveredAt" | "holdUntil" | "servedAt"): { readonly [K in typeof field]?: number } => {
      const raw = record[field]
      return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? { [field]: raw } as never : {}
    }
    result[id] = {
      failures: failures as number,
      next,
      ...(reason === undefined ? {} : { reason }),
      ...stamp("recoveredAt"),
      ...stamp("holdUntil"),
      ...stamp("servedAt"),
      ...(record.refusal === true ? { refusal: true as const } : {}),
    }
  }
  return result
}

export const unavailable = (state: State, ref: { readonly providerID: string; readonly id: string }, at: number) =>
  (state[key(ref)]?.next ?? 0) > at

export const earliest = <M extends { readonly providerID: string; readonly id: string }>(
  state: State,
  candidates: readonly M[],
): { readonly model: M; readonly next: number } | undefined => {
  let result: { readonly model: M; readonly next: number } | undefined
  for (const model of candidates) {
    const next = state[key(model)]?.next
    if (next === undefined || (result !== undefined && result.next <= next)) continue
    result = { model, next }
  }
  return result
}

export interface RecordOptions {
  readonly minDelayMs?: number
  readonly jitter?: number
}

const record = (
  failures: number,
  at: number,
  fault: Fault,
  reason: string | undefined,
  options: RecordOptions | undefined,
): Entry => {
  const detail = boundedReason(reason)
  const delay =
    options?.jitter === undefined ? delayMs(failures) : jitteredDelayMs(failures, options.jitter)
  return {
    failures,
    next: at + Math.max(delay, options?.minDelayMs ?? 0),
    ...(detail === undefined ? {} : { reason: detail }),
    ...(fault === "refusal" ? { refusal: true as const } : {}),
  }
}

const unresolved = (entry: Entry | undefined): Entry | undefined => (entry?.servedAt !== undefined ? undefined : entry)

export const failed = (
  state: State,
  ref: { readonly providerID: string; readonly id: string },
  at: number,
  fault: Fault,
  reason?: string,
  options?: RecordOptions,
): State => {
  const id = key(ref)
  const failures = (unresolved(state[id])?.failures ?? 0) + 1
  return { ...state, [id]: record(failures, at, fault, reason, options) }
}

export const exhausted = (
  state: State,
  ref: { readonly providerID: string; readonly id: string },
  at: number,
  fault: Fault,
  reason?: string,
  options?: RecordOptions,
): State => {
  const id = key(ref)
  const prior = unresolved(state[id])
  const failures = prior === undefined ? 2 : prior.failures + 1
  return { ...state, [id]: record(failures, at, fault, reason, options) }
}

export const deferred = (
  state: State,
  ref: { readonly providerID: string; readonly id: string },
  until: number,
): State => {
  const id = key(ref)
  const entry = state[id]
  if (entry === undefined || entry.next >= until) return state
  return { ...state, [id]: { ...entry, next: until } }
}

export const stranded = (input: {
  readonly dispatchedAt: number | undefined
  readonly now: number
  readonly stallTimeoutMs: number
}): boolean => input.dispatchedAt !== undefined && input.now - input.dispatchedAt >= input.stallTimeoutMs

export const reason = (
  state: State,
  ref: { readonly providerID: string; readonly id: string },
): string | undefined => state[key(ref)]?.reason

export const substitutedHold = (
  state: State,
  ref: { readonly providerID: string; readonly id: string },
  at: number,
): boolean => (state[key(ref)]?.holdUntil ?? 0) > at

/**
 * Called where the harness decides to substitute away from this model. Without it, a model that is
 * down never earned a hold -- `holdUntil` was only ever set by `recovered`, i.e. after the model
 * succeeded once -- so every time the backoff lapsed the next turn was spent probing a dead endpoint
 * and substituting again. On a live instance that is the officer visibly switching back to a model
 * that has refused every request, mid-slice.
 *
 * The pin is ONE SLICE, not the backoff: the agent is here to finish a seat's worth of work, and the
 * seat it can finish it on is the substitute's. Tying the pin to the failure count instead meant a
 * model with a couple of failures pulled its officer back after twenty seconds, which is exactly the
 * flapping this is for.
 */
export const heldOnSubstitution = (
  state: State,
  ref: { readonly providerID: string; readonly id: string },
  at: number,
  holdMs: number,
): State => {
  const id = key(ref)
  const entry = state[id]
  if (entry === undefined) return state
  const until = at + holdMs
  if ((entry.holdUntil ?? 0) >= until) return state
  return { ...state, [id]: { ...entry, holdUntil: until } }
}

export const provenAlive = (state: State, ref: { readonly providerID: string; readonly id: string }): boolean => {
  const row = state[key(ref)]
  return row === undefined || row.recoveredAt !== undefined
}

export const awaitingProof = (state: State, ref: { readonly providerID: string; readonly id: string }): boolean => {
  const row = state[key(ref)]
  return row !== undefined && row.recoveredAt === undefined && row.refusal !== true
}

export const DEAD_AFTER_FAILURES = 2

export const dead = (state: State, ref: { readonly providerID: string; readonly id: string }): boolean => {
  const row = state[key(ref)]
  return row !== undefined && row.recoveredAt === undefined && row.failures >= DEAD_AFTER_FAILURES
}

export const seatReserved = (
  state: State,
  model: { readonly providerID: string; readonly id: string; readonly taxonomy?: ModelTaxonomy.Taxonomy | undefined },
): boolean => ModelTaxonomy.of(model) === "special" && !dead(state, model)

const cleared = (state: State, id: string, entry: Entry, at: number, served: boolean): State => {
  if (entry.recoveredAt !== undefined) {
    if ((entry.holdUntil ?? 0) > at) {
      if (!served || entry.servedAt !== undefined) return state
      const { refusal: _refusal, ...rest } = entry
      return { ...state, [id]: { ...rest, servedAt: at } }
    }
    const next = { ...state }
    delete next[id]
    return next
  }
  const holdUntil = Math.max(entry.holdUntil ?? 0, at + holdMsFor(entry.failures))
  if (!served) return { ...state, [id]: { ...entry, recoveredAt: at, holdUntil } }
  const { refusal: _refusal, ...rest } = entry
  return { ...state, [id]: { ...rest, recoveredAt: at, servedAt: at, holdUntil } }
}

export const served = (state: State, ref: { readonly providerID: string; readonly id: string }, at: number): State => {
  const id = key(ref)
  const entry = state[id]
  return entry === undefined ? state : cleared(state, id, entry, at, true)
}

export const probeAnswered = (
  state: State,
  ref: { readonly providerID: string; readonly id: string },
  at: number,
): State => {
  const id = key(ref)
  const entry = state[id]
  if (entry === undefined || entry.refusal === true) return state
  return cleared(state, id, entry.next > at ? { ...entry, next: at } : entry, at, false)
}

export const forgotten = (state: State, ref: { readonly providerID: string; readonly id: string }): State => {
  const id = key(ref)
  if (state[id] === undefined) return state
  const next = { ...state }
  delete next[id]
  return next
}

const capabilitiesUnknown = (capabilities: ModelV2.Capabilities): boolean =>
  !capabilities.tools && capabilities.input.length === 0 && capabilities.output.length === 0

export const capabilitiesMatch = (
  required: ModelV2.Capabilities | undefined,
  candidate: ModelV2.Capabilities | undefined,
): boolean => {
  if (required === undefined || candidate === undefined) return true
  if (capabilitiesUnknown(required) || capabilitiesUnknown(candidate)) return true
  if (required.tools && !candidate.tools) return false
  return (
    required.input.every((kind) => candidate.input.includes(kind)) &&
    required.output.every((kind) => candidate.output.includes(kind))
  )
}

export const capabilityDistance = (
  required: ModelV2.Capabilities | undefined,
  candidate: ModelV2.Capabilities | undefined,
): number => {
  if (required === undefined || candidate === undefined) return 0
  if (capabilitiesUnknown(required) || capabilitiesUnknown(candidate)) return 0
  const extra = (superset: readonly string[], subset: readonly string[]) =>
    superset.filter((kind) => !subset.includes(kind)).length
  return (
    (candidate.tools && !required.tools ? 1 : 0) +
    extra(candidate.input, required.input) +
    extra(candidate.output, required.output) +
    extra(required.input, candidate.input) +
    extra(required.output, candidate.output)
  )
}
