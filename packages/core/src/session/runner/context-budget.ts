export * as ContextBudget from "./context-budget"

import type { ConfigContext } from "../../config/context"
import type { SessionType } from "../config-resolve"

export type Category = "system" | "messages" | "tool_output"

export interface Profile {
  readonly system: number
  readonly messages: number
  readonly tool_output: number
}

export type Layout = "officer" | "sub-agent"

export const DEFAULT_PROFILES: Readonly<Record<Layout, Profile>> = {
  officer: { system: 29, messages: 47, tool_output: 24 },
  "sub-agent": { system: 29, messages: 36, tool_output: 35 },
}

export const enabled = (config: ConfigContext.Info | undefined, sessionOverride: boolean | undefined): boolean =>
  sessionOverride ?? config?.enabled ?? true

export const resolve = (config: ConfigContext.Info | undefined, type: SessionType): Profile => {
  const layout: Layout = type === "sub-agent" ? "sub-agent" : "officer"
  const baseline = DEFAULT_PROFILES[layout]
  const override = config?.profiles?.[layout]
  return {
    system: override?.system ?? baseline.system,
    messages: override?.messages ?? baseline.messages,
    tool_output: override?.tool_output ?? baseline.tool_output,
  }
}

export const cap = (contextSize: number, share: number): number => Math.max(0, Math.floor(contextSize * (share / 100)))

export const outputTokens = (contextSize: number, requested = 4096): number =>
  Math.max(1, Math.min(Math.floor(contextSize / 4), requested))
