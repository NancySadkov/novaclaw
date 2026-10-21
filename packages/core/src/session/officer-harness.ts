export * as OfficerHarness from "./officer-harness"

import { ConfigToolRouting } from "../config/tool-routing"


export interface StrictDetail {
  readonly enabled?: boolean
  readonly verification?: boolean
  readonly recovery?: boolean
  readonly editingAids?: boolean
  readonly budgetSteering?: boolean
  readonly attempts?: number
  readonly wallMinutes?: number
  readonly executionTokens?: number
  readonly reasoningTokens?: number
}

export const resolveStrict = (
  instance: StrictDetail | undefined,
  officer: StrictDetail | undefined,
  session: StrictDetail | undefined,
): StrictDetail => ({
  enabled: session?.enabled ?? officer?.enabled ?? instance?.enabled,
  verification: session?.verification ?? officer?.verification ?? instance?.verification,
  recovery: session?.recovery ?? officer?.recovery ?? instance?.recovery,
  editingAids: session?.editingAids ?? officer?.editingAids ?? instance?.editingAids,
  budgetSteering: session?.budgetSteering ?? officer?.budgetSteering ?? instance?.budgetSteering,
  attempts: session?.attempts ?? officer?.attempts ?? instance?.attempts,
  wallMinutes: session?.wallMinutes ?? officer?.wallMinutes ?? instance?.wallMinutes,
  executionTokens: session?.executionTokens ?? officer?.executionTokens ?? instance?.executionTokens,
  reasoningTokens: session?.reasoningTokens ?? officer?.reasoningTokens ?? instance?.reasoningTokens,
})

export type AffectiveValue = boolean | { readonly enabled?: boolean; readonly temperature?: number; readonly extended?: boolean }

export const normalizeAffective = (
  value: AffectiveValue | undefined,
): { readonly enabled?: boolean; readonly temperature?: number; readonly extended?: boolean } =>
  typeof value === "boolean" ? { enabled: value } : (value ?? {})

export interface AffectiveResolved {
  readonly enabled: boolean
  readonly temperature?: number
  readonly extended: boolean
}

export const resolveAffective = (
  instance: { readonly enabled?: boolean; readonly temperature?: number; readonly extended?: boolean } | undefined,
  officer: AffectiveValue | undefined,
  sessionStance: boolean | undefined,
): AffectiveResolved => {
  const detail = normalizeAffective(officer)
  return {
    enabled: sessionStance ?? detail.enabled ?? instance?.enabled ?? false,
    temperature: detail.temperature ?? instance?.temperature,
    extended: detail.extended ?? instance?.extended ?? false,
  }
}

export const chainDeclared = <T>(resolvedValue: T | undefined, baseValue: T | undefined): T | undefined =>
  resolvedValue !== baseValue ? resolvedValue : undefined

export const applyOfficerHorizon = (
  routingOffered: (name: string) => boolean,
  officerTools: Record<string, boolean> | undefined,
): ((name: string) => boolean) => {
  if (officerTools === undefined) return routingOffered
  return (name: string): boolean => {
    if (ConfigToolRouting.ESSENTIAL_TOOLS.has(name)) return true
    const officer = officerTools[name]
    if (officer === false) return false
    if (officer === true) return true
    return routingOffered(name)
  }
}

export const CEO_DIRECT_WORK_DENIALS: Readonly<Record<string, boolean>> = {
  bash: false,
  js: false,
  edit: false,
  write: false,
  apply_patch: false,
  "write-hex": false,
  computer: false,
  trash: false,
  revert: false,
  quality_provision: false,
  define_tool: false,
}

export const withCeoDirectWorkDenials = (input: {
  readonly isCeo: boolean
  readonly tools: Record<string, boolean> | undefined
}): Record<string, boolean> | undefined =>
  input.isCeo ? { ...CEO_DIRECT_WORK_DENIALS, ...(input.tools ?? {}) } : input.tools
