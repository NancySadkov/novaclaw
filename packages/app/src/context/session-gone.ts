import type { ServerConnection } from "./server"

export function forgetGoneSession(input: {
  readonly session: { readonly forget: (sessionID: string) => void }
  readonly tabs: {
    readonly removeSessionTab: (tab: { readonly server: ServerConnection.Key; readonly sessionId: string }) => void
  }
  readonly server: ServerConnection.Key
  readonly sessionID: string
}): void {
  input.session.forget(input.sessionID)
  input.tabs.removeSessionTab({ server: input.server, sessionId: input.sessionID })
}

export function revalidateSessionTabs(input: {
  readonly session: {
    readonly revalidate: (sessionIDs: readonly string[], signal?: AbortSignal) => Promise<readonly string[]>
    readonly forget: (sessionID: string) => void
  }
  readonly tabs: {
    readonly ready: () => boolean
    readonly store: ReadonlyArray<
      | {
          readonly type: "session"
          readonly server: ServerConnection.Key
          readonly sessionId: string
          readonly agent?: string | undefined
          readonly worker?: boolean | undefined
        }
      | { readonly type: string; readonly server: ServerConnection.Key }
    >
    readonly removeSessionTab: (tab: { readonly server: ServerConnection.Key; readonly sessionId: string }) => void
  }
  readonly server: ServerConnection.Key
  readonly signal?: AbortSignal
}): Promise<readonly string[]> {
  if (!input.tabs.ready()) return Promise.resolve([])
  const colleagueSessions = new Set(
    input.tabs.store
      .filter(
        (tab): tab is { type: "session"; server: ServerConnection.Key; sessionId: string; agent: string } =>
          tab.type === "session" &&
          tab.server === input.server &&
          (tab as { agent?: string }).agent !== undefined &&
          (tab as { worker?: boolean }).worker !== true,
      )
      .map((tab) => tab.sessionId),
  )
  const sessionIDs = input.tabs.store
    .filter(
      (tab): tab is { readonly type: "session"; readonly server: ServerConnection.Key; readonly sessionId: string } =>
        tab.type === "session" && tab.server === input.server,
    )
    .map((tab) => tab.sessionId)
  if (sessionIDs.length === 0) return Promise.resolve([])
  return input.session
    .revalidate(sessionIDs, input.signal)
    .then((gone) => {
      for (const sessionID of gone) {
        if (colleagueSessions.has(sessionID)) continue
        forgetGoneSession({ session: input.session, tabs: input.tabs, server: input.server, sessionID })
      }
      return gone
    })
    .catch(() => [])
}
