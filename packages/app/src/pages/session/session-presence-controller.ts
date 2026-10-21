import { createEffect, createSignal, on, onCleanup } from "solid-js"
import { makeEventListener } from "@solid-primitives/event-listener"
import type { SessionPresenceSnapshot } from "@novaclaw/sdk/v2/client"
import { HEARTBEAT_SECONDS } from "./session-presence"

const VIEWER_STORAGE_KEY = "novaclaw.presence.viewer"

export const viewerID = () => {
  try {
    const existing = sessionStorage.getItem(VIEWER_STORAGE_KEY)
    if (existing) return existing
    const created = `vw_${crypto.randomUUID()}`
    sessionStorage.setItem(VIEWER_STORAGE_KEY, created)
    return created
  } catch {
    return `vw_${Math.random().toString(36).slice(2)}`
  }
}

export interface PresenceReport {
  sessionID: string
  viewerID: string
  label: string
  kind?: "human" | "agent" | "peer"
  writing?: boolean
  action?: "report" | "claim" | "detach"
}

export const createSessionPresence = (input: {
  sessionID: () => string | undefined
  label: () => string
  writing: () => boolean
  report: (report: PresenceReport) => Promise<SessionPresenceSnapshot | undefined>
}) => {
  const self = viewerID()
  const [visible, setVisible] = createSignal(typeof document === "undefined" || document.visibilityState !== "hidden")

  if (typeof document !== "undefined") {
    makeEventListener(document, "visibilitychange", () => setVisible(document.visibilityState !== "hidden"))
  }

  const send = (sessionID: string, action: PresenceReport["action"], writing: boolean) =>
    void input.report({ sessionID, viewerID: self, label: input.label(), writing, action })

  createEffect(
    on([input.sessionID, visible], ([sessionID, isVisible], previous) => {
      const previousID = previous?.[0]
      if (previousID && (previousID !== sessionID || !isVisible)) send(previousID, "detach", false)
      if (!sessionID || !isVisible) return
      send(sessionID, "report", input.writing())
      const timer = setInterval(() => send(sessionID, "report", input.writing()), HEARTBEAT_SECONDS * 1000)
      onCleanup(() => clearInterval(timer))
    }),
  )

  createEffect(
    on(
      () => (input.sessionID() && visible() ? input.writing() : undefined),
      (writing, previous) => {
        if (writing === undefined || previous === undefined || writing === previous) return
        const sessionID = input.sessionID()
        if (sessionID) send(sessionID, "report", writing)
      },
    ),
  )

  onCleanup(() => {
    const sessionID = input.sessionID()
    if (sessionID) send(sessionID, "detach", false)
  })

  return {
    viewerID: self,
    takeOver: () => {
      const sessionID = input.sessionID()
      if (sessionID) send(sessionID, "claim", input.writing())
    },
  }
}
