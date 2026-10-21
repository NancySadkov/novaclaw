export * as AgentDefaults from "./agent-defaults"

import type { ConfigAgent } from "../config/agent"
import { ModelV2 } from "../model"
import { EFFECTIVE_CONFIG_DEFAULTS, type EffectiveConfig } from "./config-resolve"


export const DECLARABLE = [
  "permissionMode",
  "strict",
  "shortChat",
  "reasoningBudget",
  "maxToolTimeoutMs",
  "schedulerSliceMinutes",
  "noSubstitute",
  "contextBudget",
  "surgicalEdits",
  "quality",
  "affective",
  "tools",
  "adhocTools",
] as const
export type Declarable = (typeof DECLARABLE)[number]

export const fold = (base: EffectiveConfig, agent: ConfigAgent.Info | undefined): EffectiveConfig => {
  if (agent === undefined) return { ...base }
  const next = { ...base }
  const declaredModel = (agent as unknown as Record<string, unknown>)["model"]
  if (typeof declaredModel === "string" && declaredModel.trim() !== "") {
    const parsed = ModelV2.parse(declaredModel)
    const variant = (agent as unknown as Record<string, unknown>)["variant"]
    next.model = {
      providerID: parsed.providerID,
      id: parsed.modelID,
      ...(typeof variant === "string" && variant.trim() !== "" ? { variant } : {}),
    } as EffectiveConfig["model"]
  }
  for (const field of DECLARABLE) {
    const value = (agent as unknown as Record<string, unknown>)[field]
    if (value === undefined)
      continue
      // Assigned rather than merged: a colleague's declaration IS the baseline for its chats, and the
      // narrowing rules that matter run later, over the chain (`resolveConfig`) and the ceilings.
    ;(next as unknown as Record<string, unknown>)[field] = value
  }
  for (const key of ["affective"] as const) {
    const raw = (agent as unknown as Record<string, unknown>)[key]
    if (typeof raw !== "object" || raw === null) continue
    const { enabled, ...rest } = raw as Record<string, unknown>
    const mutable = next as unknown as Record<string, unknown>
    mutable[key] = typeof enabled === "boolean" ? enabled : undefined
    if (Object.keys(rest).length > 0) mutable[`${key}Detail`] = rest
  }
  const kind = (agent as unknown as Record<string, unknown>)["kind"]
  if (kind === "chat" || kind === "human") next.shortChat = true
  else if (kind === "agent") next.shortChat = false
  return next
}

export const declaredBy = (agent: ConfigAgent.Info | undefined): readonly string[] => {
  if (agent === undefined) return []
  const record = agent as unknown as Record<string, unknown>
  const declared: string[] = DECLARABLE.filter((field) => {
    if (field !== "affective") return record[field] !== undefined
    const raw = record[field]
    if (typeof raw === "boolean") return true
    return (
      typeof raw === "object" && raw !== null && typeof (raw as Record<string, unknown>)["enabled"] === "boolean"
    )
  })
  if (typeof record["model"] === "string" && record["model"].trim() !== "") declared.push("model")
  for (const key of ["affective"] as const) {
    const raw = record[key]
    if (typeof raw !== "object" || raw === null) continue
    const { enabled: _stance, ...rest } = raw as Record<string, unknown>
    if (Object.keys(rest).length > 0) declared.push(`${key}Detail`)
  }
  return declared
}

export const NONE: EffectiveConfig = EFFECTIVE_CONFIG_DEFAULTS
