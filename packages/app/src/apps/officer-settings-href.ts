export const OFFICER_SETTINGS_TABS = [
  "stats",
  "work",
  "capabilities",
  "profile",
  "mind",
  "viscerals",
  "feelings",
  "diary",
  "genome",
  "delivery",
  "context",
  "quality",
  "nudges",
  "schedule",
] as const

export type OfficerSettingsTab = (typeof OFFICER_SETTINGS_TABS)[number]

export const officerSettingsTabOf = (raw: string | undefined): OfficerSettingsTab | undefined =>
  OFFICER_SETTINGS_TABS.find((tab) => tab === raw)

const safeReturn = (returnTo: string | undefined) =>
  returnTo?.startsWith("/") && !returnTo.startsWith("//") ? returnTo : undefined

export const officerSettingsHref = (input: {
  readonly agentID: string
  readonly tab?: OfficerSettingsTab
  readonly sessionID?: string
  readonly returnTo?: string
}): string => {
  const query = new URLSearchParams()
  if (input.tab) query.set("tab", input.tab)
  if (input.sessionID) query.set("session", input.sessionID)
  const returnTo = safeReturn(input.returnTo)
  if (returnTo) query.set("returnTo", returnTo)
  const search = query.toString()
  return `/officers/${encodeURIComponent(input.agentID)}/settings${search ? `?${search}` : ""}`
}
