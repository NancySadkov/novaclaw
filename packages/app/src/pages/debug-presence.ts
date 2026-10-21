import type { SessionPresenceSnapshot, SessionStatus } from "@novaclaw/sdk/v2/client"
import { isSessionWorking } from "@/context/session-working"
import { VIEWER_TTL_SECONDS } from "./session/session-presence"


export const debugPresenceBusy = (status: SessionStatus | undefined): boolean => isSessionWorking(status)

export interface DebugPresenceViewer {
  readonly viewerID: string
  readonly label: string
  readonly kind: "human" | "agent" | "peer"
  readonly driving: boolean
  readonly writing: boolean
}

export interface DebugPresenceCell {
  readonly attached: number
  readonly viewers: ReadonlyArray<DebugPresenceViewer>
  readonly busy: boolean
  readonly unverified: boolean
  readonly text: string
  readonly title: string
}

const TTL_MS = VIEWER_TTL_SECONDS * 1000

const formatAge = (ms: number) => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 90) return `${seconds}s ago`
  return `${Math.round(seconds / 60)}m ago`
}

const describeViewer = (viewer: DebugPresenceViewer) => {
  const flags = [viewer.driving ? "driving" : undefined, viewer.writing ? "writing" : undefined].filter(
    (flag): flag is string => flag !== undefined,
  )
  return flags.length === 0 ? viewer.label : `${viewer.label} (${flags.join(", ")})`
}

export const debugPresenceCell = (input: {
  readonly snapshot: SessionPresenceSnapshot | undefined
  readonly busy: boolean
  readonly readAt: number | undefined
  readonly now: number
}): DebugPresenceCell => {
  const viewers: DebugPresenceViewer[] = (input.snapshot?.viewers ?? []).map((viewer) => ({
    viewerID: viewer.viewerID,
    label: viewer.label,
    kind: viewer.kind,
    driving: viewer.viewerID === input.snapshot?.control,
    writing: viewer.writing,
  }))
  const unverified =
    viewers.length > 0 && (input.readAt === undefined || input.now - input.readAt > TTL_MS)
  const parts = [
    viewers.length === 0
      ? "unattended"
      : `${viewers.length} attached · ${viewers.map(describeViewer).join(", ")}`,
  ]
  if (input.busy) parts.push("busy")
  if (unverified) {
    parts.push(input.readAt === undefined ? "unverified (not read yet)" : `unverified (read ${formatAge(input.now - input.readAt)})`)
  }
  return {
    attached: viewers.length,
    viewers,
    busy: input.busy,
    unverified,
    text: parts.join(" · "),
    title: viewers.map((viewer) => `${viewer.viewerID} (${viewer.kind})`).join(" · "),
  }
}

export interface DebugPresenceOrphan {
  readonly sessionID: string
  readonly attached: number
}

export const debugPresenceOrphans = (
  presence: Readonly<Record<string, SessionPresenceSnapshot | undefined>>,
  known: ReadonlySet<string>,
): DebugPresenceOrphan[] =>
  Object.entries(presence)
    .filter(([sessionID, snapshot]) => !known.has(sessionID) && (snapshot?.viewers.length ?? 0) > 0)
    .map(([sessionID, snapshot]) => ({ sessionID, attached: snapshot!.viewers.length }))
    .sort((a, b) => (a.sessionID < b.sessionID ? -1 : a.sessionID > b.sessionID ? 1 : 0))

export const debugPresenceOrphanText = (
  orphans: ReadonlyArray<DebugPresenceOrphan>,
  unverified = false,
): string | undefined => {
  if (orphans.length === 0) return undefined
  const rooms = orphans.map((orphan) => `${orphan.sessionID} (${orphan.attached} attached)`).join(", ")
  const line = `presence for ${orphans.length} session${orphans.length === 1 ? "" : "s"} not listed above: ${rooms}`
  return unverified ? `${line} · unverified` : line
}
