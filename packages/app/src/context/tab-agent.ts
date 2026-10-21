import type { ServerConnection } from "./server"
import type { Tab } from "./tabs"

export function findAgentTab(
  tabs: readonly Tab[],
  server: ServerConnection.Key,
  agent: string | undefined,
  exceptSession?: string,
) {
  if (agent === undefined) return -1
  return tabs.findIndex((tab) => {
    if (tab.type === "agent") return tab.server === server && tab.agent === agent
    if (tab.type !== "session") return false
    return tab.server === server && tab.worker !== true && tab.agent === agent && tab.sessionId !== exceptSession
  })
}

export function officerTabAgent(
  tabs: readonly Tab[],
  server: ServerConnection.Key,
  sessionID: string | undefined,
): string | undefined {
  if (sessionID === undefined) return undefined
  const tab = tabs.find(
    (item): item is Extract<Tab, { type: "session" }> =>
      item.type === "session" && item.server === server && item.sessionId === sessionID,
  )
  if (tab === undefined || tab.worker === true) return undefined
  return tab.agent
}
