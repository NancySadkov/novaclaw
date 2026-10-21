import type { ComposerFeatureOrigin } from "@/components/composer"
import { SessionFeature } from "@novaclaw/schema/session-feature"
import type { SessionFeatureName } from "@/utils/fs-api"

export const FEATURE_NAMES: readonly SessionFeatureName[] = SessionFeature.Name.literals

export interface ResolvedConfigLike {
  readonly fields?: Record<
    string,
    { readonly value?: unknown; readonly origin?: string; readonly source?: { kind: string } }
  >
}

export const featureOrigins = (
  resolved: ResolvedConfigLike | undefined,
): Partial<Record<SessionFeatureName, ComposerFeatureOrigin>> => {
  if (!resolved) return {}
  const out: Partial<Record<SessionFeatureName, ComposerFeatureOrigin>> = {}
  for (const name of FEATURE_NAMES) {
    const field = resolved.fields?.[name]
    if (!field) continue
    if (field.origin !== undefined) {
      out[name] = { kind: "session" }
      continue
    }
    else if (field.source?.kind === "agent") out[name] = { kind: "officer" }
    else if (field.source?.kind === "instance") out[name] = { kind: "instance" }
  }
  return out
}

export const resolvedStances = (
  resolved: ResolvedConfigLike | undefined,
): Partial<Record<SessionFeatureName, boolean>> => {
  if (!resolved) return {}
  const out: Partial<Record<SessionFeatureName, boolean>> = {}
  for (const name of FEATURE_NAMES) {
    const value = resolved.fields?.[name]?.value
    if (typeof value === "boolean") out[name] = value
  }
  return out
}

export const switchStance = (input: {
  readonly own: boolean | undefined
  readonly kernel: boolean | undefined
  readonly baseline: boolean
}): boolean => input.own ?? input.kernel ?? input.baseline

