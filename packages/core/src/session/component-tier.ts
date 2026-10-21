export * as SessionComponentTier from "./component-tier"

import type { SessionComponentRegistry } from "./component-registry"

export const TIERS = ["operational", "privileged"] as const
export type Tier = (typeof TIERS)[number]

export const TIER_ACTION = {
  privileged: "session_privileged",
} as const

export const CROSS_READ_KIND_TIERS: Record<SessionComponentRegistry.KernelKind, Tier> = {
  title: "operational",
  tuning: "operational",
  permission_mode: "operational",
  working_folder: "operational",
  missing_working_folder: "operational",
  device: "operational",
  priority: "operational",
  model: "operational",
  agent: "operational",
  session_type: "operational",
  responder: "operational",
  strict: "operational",
  goal: "privileged",
  durable: "privileged",
  durable_prompt: "privileged",
  coordination_prompt: "privileged",
  todo_prompt: "privileged",
  plan: "privileged",
  control_binding: "operational",
  observation: "operational",
}
const CROSS_READ_TIERS: Readonly<Record<string, Tier>> = CROSS_READ_KIND_TIERS

export const readTierOf = (kind: string, crossSession: boolean): Tier =>
  crossSession ? (CROSS_READ_TIERS[kind] ?? "privileged") : "operational"
