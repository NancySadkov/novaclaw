export * as ToolPolicy from "./tool-policy"

import { createHash } from "node:crypto"
import { Duration, Effect, Schema } from "effect"

export const POLICY_ID_PATTERN = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/


export const RANK = { allow: 0, context: 1, patch: 2, approve: 3, deny: 4, halt: 5 } as const

export type OutcomeType = keyof typeof RANK

export const OUTCOME_TYPES = ["allow", "context", "patch", "approve", "deny", "halt"] as const

type OutcomeTypesMatchRank = [OutcomeType] extends [(typeof OUTCOME_TYPES)[number]]
  ? [(typeof OUTCOME_TYPES)[number]] extends [OutcomeType]
    ? true
    : ["OUTCOME_TYPES has entries RANK does not", Exclude<(typeof OUTCOME_TYPES)[number], OutcomeType>]
  : ["OUTCOME_TYPES is missing", Exclude<OutcomeType, (typeof OUTCOME_TYPES)[number]>]
const _outcomeTypesMatchRank: OutcomeTypesMatchRank = true
void _outcomeTypesMatchRank

export type Outcome =
  | { readonly type: "allow" }
  /** Put this sentence in front of the model with the tool's result. The call runs unchanged. */
  | { readonly type: "context"; readonly text: string }
  /**
   * Replace these TOP-LEVEL fields of the tool's input. `reason` is model-facing and mandatory:
   * a rewrite the model is not told about is the defect the receipt clause names.
   */
  | { readonly type: "patch"; readonly fields: Readonly<Record<string, unknown>>; readonly reason: string }
  /**
   * Ask the human first. Spent through the EXISTING permission ask (`PermissionV2.assert` with
   * `minimumEffect: "ask"`), never a parallel approval mechanism — see the gate.
   */
  | {
      readonly type: "approve"
      readonly action: string
      readonly resources: readonly string[]
      readonly save?: readonly string[]
      readonly reason: string
    }
  /** Refuse this call. The session continues and the model may route around it. */
  | { readonly type: "deny"; readonly reason: string }
  /** Refuse this call AND stop the drain. Strictly more than a deny; see the header. */
  | { readonly type: "halt"; readonly reason: string }

export interface Request {
  readonly sessionID: string
  readonly agent: string
  readonly tool: string
  readonly toolCallID: string
  readonly input: Readonly<Record<string, unknown>>
  readonly directory: string
}

export interface Provider {
  readonly id: string
  readonly describe: string
  readonly alwaysOn?: boolean
  readonly safetyCritical?: boolean
  readonly evaluate: (request: Request) => Effect.Effect<Outcome>
}

export const alwaysOn = (provider: Provider) => provider.alwaysOn !== false
export const safetyCritical = (provider: Provider) => provider.safetyCritical !== false

export const PROVIDER_BUDGET = Duration.seconds(5)

export type Unavailability = "timed-out" | "errored"

export type Result =
  | { readonly id: string; readonly kind: "answered"; readonly outcome: Outcome; readonly safetyCritical: boolean }
  | { readonly id: string; readonly kind: Unavailability; readonly safetyCritical: boolean }

export interface Decision {
  readonly type: OutcomeType
  readonly detail: string
  readonly patch: Readonly<Record<string, unknown>>
  readonly notes: readonly string[]
  readonly approvals: readonly {
    readonly id: string
    readonly action: string
    readonly resources: readonly string[]
    readonly save?: readonly string[]
    readonly reason: string
  }[]
  readonly providers: readonly { readonly id: string; readonly outcome: string; readonly detail?: string }[]
}

const unavailabilityDetail = (result: Result & { readonly kind: Unavailability }) =>
  result.kind === "timed-out"
    ? `the policy \`${result.id}\` did not answer within ${Duration.toSeconds(PROVIDER_BUDGET)} seconds`
    : `the policy \`${result.id}\` failed while deciding`

export function compose(results: readonly Result[]): Decision {
  const sorted = [...results].toSorted((a, b) => a.id.localeCompare(b.id))

  const contributions = sorted.map((result) =>
    result.kind === "answered"
      ? { id: result.id, outcome: result.outcome, unavailable: undefined }
      : {
          id: result.id,
          outcome: (result.safetyCritical
            ? { type: "deny", reason: unavailabilityDetail(result) }
            : { type: "allow" }) satisfies Outcome as Outcome,
          unavailable: result.kind,
        },
  )

  const providers = contributions.map((entry) => ({
    id: entry.id,
    outcome: entry.unavailable ?? entry.outcome.type,
    ...(detailOf(entry.outcome) === undefined ? {} : { detail: detailOf(entry.outcome)! }),
  }))

  let verdict: OutcomeType = "allow"
  const notes: string[] = []
  const approvals: Array<Decision["approvals"][number]> = []
  const patch: Record<string, unknown> = {}
  const patchedBy = new Map<string, string>()
  const conflicts: string[] = []
  const refusals: string[] = []

  for (const { id, outcome } of contributions) {
    if (RANK[outcome.type] > RANK[verdict]) verdict = outcome.type
    switch (outcome.type) {
      case "allow":
        break
      case "context":
        notes.push(`[policy ${id}] ${outcome.text}`)
        break
      case "patch":
        notes.push(`[policy ${id}] ${outcome.reason}`)
        for (const [key, value] of Object.entries(outcome.fields)) {
          const owner = patchedBy.get(key)
          if (owner !== undefined && !sameValue(patch[key], value)) {
            conflicts.push(
              `\`${key}\` is claimed by both \`${owner}\` and \`${id}\`, with different values`,
            )
            continue
          }
          patch[key] = value
          patchedBy.set(key, owner ?? id)
        }
        break
      case "approve":
        approvals.push({
          id,
          action: outcome.action,
          resources: outcome.resources,
          ...(outcome.save === undefined ? {} : { save: outcome.save }),
          reason: outcome.reason,
        })
        break
      case "deny":
      case "halt":
        refusals.push(`\`${id}\`: ${outcome.reason}`)
        break
    }
  }

  if (conflicts.length > 0 && RANK[verdict] < RANK.deny) {
    return {
      type: "deny",
      detail:
        `Two installed policies disagree about how to rewrite this call, so nothing ran: ` +
        `${conflicts.join("; ")}. This is refused rather than resolved by an ordering rule, because ` +
        `running arguments neither policy asked for would be worse than running none.`,
      patch: {},
      notes,
      approvals: [],
      providers,
    }
  }

  return {
    type: verdict,
    detail: detailFor(verdict, { refusals, approvals, notes, patch }),
    patch: verdict === "deny" || verdict === "halt" ? {} : patch,
    notes,
    approvals: verdict === "deny" || verdict === "halt" ? [] : approvals,
    providers,
  }
}

function detailOf(outcome: Outcome): string | undefined {
  switch (outcome.type) {
    case "allow":
      return undefined
    case "context":
      return outcome.text
    case "patch":
    case "deny":
    case "halt":
      return outcome.reason
    case "approve":
      return outcome.reason
  }
}

function detailFor(
  verdict: OutcomeType,
  parts: {
    readonly refusals: readonly string[]
    readonly approvals: Decision["approvals"]
    readonly notes: readonly string[]
    readonly patch: Readonly<Record<string, unknown>>
  },
): string {
  switch (verdict) {
    case "halt":
      return `Stopped by an installed policy before this call ran — ${parts.refusals.join("; ")}.`
    case "deny":
      return `Refused by an installed policy before this call ran — ${parts.refusals.join("; ")}.`
    case "approve":
      return `Held for your approval by an installed policy — ${parts.approvals
        .map((approval) => `\`${approval.id}\`: ${approval.reason}`)
        .join("; ")}.`
    case "patch":
      return `An installed policy rewrote ${Object.keys(parts.patch)
        .toSorted()
        .map((key) => `\`${key}\``)
        .join(", ")} before this call ran — ${parts.notes.join(" ")}`
    case "context":
      return parts.notes.join(" ")
    case "allow":
      return "Every installed policy allowed this call."
  }
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  try {
    return JSON.stringify(left) === JSON.stringify(right)
  } catch {
    return false
  }
}

export function applyPatch(
  input: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return { ...input, ...patch }
}

export const decisionID = (sessionID: string, toolCallID: string, tool: string) =>
  "pol_" + createHash("sha256").update(`${sessionID}\n${toolCallID}\n${tool}`).digest("hex").slice(0, 24)

export class RegistrationError extends Schema.TaggedErrorClass<RegistrationError>()("ToolPolicy.RegistrationError", {
  id: Schema.String,
  message: Schema.String,
}) {}

export const validateRegistration = (id: string, installed: ReadonlySet<string>): Effect.Effect<void, RegistrationError> => {
  if (!POLICY_ID_PATTERN.test(id))
    return Effect.fail(
      new RegistrationError({
        id,
        message:
          `"${id}" is not a legal policy id. An id is 1-64 characters of lowercase letters, digits, ` +
          `'-' and '.', with no leading or trailing separator — the grammar a stored policy switch is ` +
          `keyed by, so that every installed policy can always be named.`,
      }),
    )
  if (installed.has(id))
    return Effect.fail(
      new RegistrationError({
        id,
        message:
          `A policy is already installed under the id "${id}". Ids are how a policy switch names a ` +
          `policy and how a receipt attributes an intervention; two providers sharing one would make ` +
          `both unattributable.`,
      }),
    )
  return Effect.void
}

export type SwitchDeclaration = Readonly<Record<string, { readonly enabled?: boolean } | undefined>>

export function disabledPolicies(declarations: readonly (SwitchDeclaration | undefined)[]): Set<string> {
  const off = new Set<string>()
  for (const declaration of declarations) {
    if (!declaration) continue
    for (const [id, choice] of Object.entries(declaration)) {
      if (choice?.enabled === false) off.add(id)
      else off.delete(id)
    }
  }
  return off
}

export function missingPolicyRefusal(missing: readonly string[], file: string, installed: readonly string[]) {
  const names = missing.map((id) => `\`${id}\``).join(", ")
  return (
    `Refused before running: this folder's \`${file.replaceAll("\\", "/")}\` asks for the pre-action ` +
    `${missing.length === 1 ? "policy" : "policies"} ${names}, and ${missing.length === 1 ? "it is" : "they are"} ` +
    `not installed in this NovaClaw. A requested guard that is missing is not the same as no guard, so ` +
    `every tool call in this folder is refused rather than run unpoliced — retrying, or calling a ` +
    `different tool, will be refused the same way. ` +
    `Installed policies right now: ${installed.length === 0 ? "(none)" : installed.map((id) => `\`${id}\``).join(", ")}. ` +
    `The user can fix this by installing the missing ${missing.length === 1 ? "policy" : "policies"} or by ` +
    `removing the entry from the \`policies\` section of that file; say so in your reply and stop retrying.`
  )
}

export function disabledPolicyRefusal(disabled: readonly string[], file: string) {
  const names = disabled.map((id) => `\`${id}\``).join(", ")
  const one = disabled.length === 1
  return (
    `Refused before running: this folder's \`${file.replaceAll("\\", "/")}\` asks for the pre-action ` +
    `${one ? "policy" : "policies"} ${names}, which ${one ? "is" : "are"} installed in this NovaClaw but ` +
    `switched OFF in Settings. A requested guard that has been turned off is not the same as no guard, so ` +
    `every tool call in this folder is refused rather than run unpoliced — retrying, or calling a different ` +
    `tool, will be refused the same way. Only the person at this computer can resolve it, in Settings → ` +
    `Policies (switch ${one ? "it" : "them"} back on) or by removing the entry from the \`policies\` section ` +
    `of that file. You cannot fix this from inside the session: say so in your reply and stop retrying.`
  )
}
