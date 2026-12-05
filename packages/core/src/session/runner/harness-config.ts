export * as HarnessConfig from "./harness-config"


import { Config } from "../../config"
import { ConfigAgent } from "../../config/agent"
import { ConfigHarnessDrives } from "../../config/harness-drives"
import { ConfigProviderConnection } from "../../config/provider-connection"
import { Quality } from "./quality"
import { OfficerHarness } from "../officer-harness"
import type { ShortAnswer } from "./short-answer"

export const EXPERTISE_HINT =
  "#<OPERATOR_NAME> is not a technical expert. Explain what you do in plain language, avoid unexplained jargon, and prefer simple summaries over technical detail."

export const DEFAULT_AGENT_SHELL = "bash"

export const providerLiveness = (entries: readonly Config.Entry[]): ShortAnswer.Liveness => ({
  stallTimeoutMs: ConfigProviderConnection.stallTimeoutMs(Config.latest(entries, "provider_connection")),
  attemptTimeoutMs: ConfigProviderConnection.attemptTimeoutMs(Config.latest(entries, "provider_connection")),
  prefillTimeoutMs: ConfigProviderConnection.prefillTimeoutMs(Config.latest(entries, "provider_connection")),
})

export const providerLivenessOf = (derived: Derived): ShortAnswer.Liveness => ({
  stallTimeoutMs: derived.providerStallTimeoutMs,
  attemptTimeoutMs: derived.providerAttemptTimeoutMs,
  prefillTimeoutMs: derived.providerPrefillTimeoutMs,
})

export interface Options {
  readonly shell?: string
}

export interface Derived {
  readonly entries: readonly Config.Entry[]
  readonly expertiseHint: string | undefined
  readonly quality: Quality.Config
  readonly shell: string
  readonly strict: OfficerHarness.StrictDetail | undefined
  readonly affective:
    | { readonly enabled?: boolean; readonly temperature?: number; readonly extended?: boolean }
    | undefined
  readonly drives: ConfigHarnessDrives.Resolved
  readonly context: ConfigAgent.Info["context"]
  readonly toolRouting: Config.Info["tool_routing"]
  readonly providerStallTimeoutMs: number
  readonly providerAttemptTimeoutMs: number
  readonly providerPrefillTimeoutMs: number
}

export interface OfficerLayer {
  readonly qualityConfig?: Quality.RawConfig
  readonly context?: ConfigAgent.Info["context"]
  readonly strict?: OfficerHarness.StrictDetail
  readonly affective?: { readonly temperature?: number; readonly extended?: boolean }
}

export const withOfficer = <T extends Derived>(derived: T, officer: OfficerLayer | undefined): T => {
  if (officer === undefined) return derived
  const defined = <V extends object>(value: V | undefined): Partial<V> | undefined => {
    if (value === undefined) return undefined
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) if (entry !== undefined) out[key] = entry
    return Object.keys(out).length > 0 ? (out as Partial<V>) : undefined
  }
  const officerAffective = defined(officer.affective)
  return {
    ...derived,
    quality: officer.qualityConfig === undefined ? derived.quality : Quality.resolve(officer.qualityConfig),
    context: officer.context ?? derived.context,
    strict: OfficerHarness.resolveStrict(undefined, officer.strict, undefined),
    affective:
      officerAffective === undefined
        ? derived.affective
        : { ...derived.affective, ...officerAffective },
  }
}

export const derive = (entries: readonly Config.Entry[], options: Options = {}): Derived => {
  const liveness = providerLiveness(entries)
  return {
    entries,
    expertiseHint: Config.latest(entries, "expertise") === "normal" ? EXPERTISE_HINT : undefined,
    quality: Quality.resolve(undefined),
    shell: options.shell ?? DEFAULT_AGENT_SHELL,
    strict: undefined,
    affective: undefined,
    drives: ConfigHarnessDrives.resolve(Config.latest(entries, "harness_drives")),
    context: undefined,
    toolRouting: Config.latest(entries, "tool_routing"),
    providerStallTimeoutMs: liveness.stallTimeoutMs,
    providerAttemptTimeoutMs: liveness.attemptTimeoutMs,
    providerPrefillTimeoutMs: liveness.prefillTimeoutMs,
  }
}
