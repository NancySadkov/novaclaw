export const CORE_TOOLS = ["read", "grep", "glob", "write", "edit", "apply_patch", "bash", "task", "webfetch"] as const

export interface OfficerCapabilities {
  readonly fullAccess: boolean
  readonly tools: Readonly<Record<string, boolean>>
  readonly computerUse: boolean
}

export const officerCapabilities = (config: Record<string, unknown> | undefined): OfficerCapabilities => {
  const tools =
    typeof config?.tools === "object" && config.tools !== null && !Array.isArray(config.tools)
      ? (config.tools as Record<string, boolean>)
      : {}
  return {
    fullAccess: config?.fullAccess === true,
    tools,
    computerUse: tools["computer"] !== false,
  }
}

export const withToolOverride = (tools: Readonly<Record<string, boolean>>, name: string, enabled?: boolean) => {
  const next = { ...tools }
  if (enabled === undefined) delete next[name]
  else next[name] = enabled
  return next
}

export const withComputerUse = (tools: Readonly<Record<string, boolean>>, enabled: boolean) =>
  withToolOverride(tools, "computer", enabled ? undefined : false)
