import type { SessionPresenceSnapshot, SessionPresenceViewer } from "@novaclaw/sdk/v2/client"


export const HANDOFF_NOTICE_SECONDS = 20

export const HEARTBEAT_SECONDS = 10

export const VIEWER_TTL_SECONDS = 40

export type PresenceLineKey =
  | "presence.watching"
  | "presence.driving"
  | "presence.contended.driving"
  | "presence.contended.youWriting"
  | "presence.contended.otherWriting"
  | "presence.handoff.youTookOver"
  | "presence.handoff.otherTookOver"
  | "presence.handoff.youInherited"
  | "presence.handoff.otherInherited"

export interface PresenceLine {
  readonly key: PresenceLineKey
  readonly values: Record<string, string>
}

export interface PresenceView {
  readonly others: ReadonlyArray<SessionPresenceViewer>
  readonly driving: boolean
  readonly line?: PresenceLine
  readonly canTakeOver: boolean
}

const nameOf = (viewer: SessionPresenceViewer) => viewer.label
const join = (viewers: ReadonlyArray<SessionPresenceViewer>) => viewers.map(nameOf).join(", ")

export const presenceView = (
  snapshot: SessionPresenceSnapshot | undefined,
  selfViewerID: string | undefined,
): PresenceView => {
  const viewers = snapshot?.viewers ?? []
  const attached = viewers.some((viewer) => viewer.viewerID === selfViewerID)
  const others = viewers.filter((viewer) => viewer.viewerID !== selfViewerID)
  const driving = attached && snapshot?.control === selfViewerID
  if (others.length === 0) return { others, driving, canTakeOver: false }
  const driver = viewers.find((viewer) => viewer.viewerID === snapshot?.control)
  const driverName = driver ? nameOf(driver) : join(others)
  const contended = snapshot?.state === "contended"
  const writers = others.filter((viewer) => viewer.writing)
  const selfWriting = viewers.some((viewer) => viewer.viewerID === selfViewerID && viewer.writing)
  const line: PresenceLine = contended
    ? driving
      ? { key: "presence.contended.driving", values: { writers: join(writers) } }
      : selfWriting
        ? { key: "presence.contended.youWriting", values: { driver: driverName } }
        : { key: "presence.contended.otherWriting", values: { writers: join(writers), driver: driverName } }
    : driving
      ? { key: "presence.driving", values: { others: join(others) } }
      : { key: "presence.watching", values: { driver: driverName } }
  return { others, driving, line, canTakeOver: attached && !driving }
}

export const presenceHandoffNotice = (
  snapshot: SessionPresenceSnapshot | undefined,
  selfViewerID: string | undefined,
  now: number,
): PresenceLine | undefined => {
  const handoff = snapshot?.handoff
  if (!handoff) return undefined
  if (now - handoff.at > HANDOFF_NOTICE_SECONDS * 1000) return undefined
  const mine = handoff.toViewerID === selfViewerID
  if (handoff.reason === "claimed") {
    return mine
      ? { key: "presence.handoff.youTookOver", values: {} }
      : { key: "presence.handoff.otherTookOver", values: { who: handoff.toLabel } }
  }
  return mine
    ? { key: "presence.handoff.youInherited", values: { who: handoff.fromLabel ?? "" } }
    : { key: "presence.handoff.otherInherited", values: { who: handoff.toLabel } }
}

export const presenceBadge = (snapshot: SessionPresenceSnapshot | undefined) => {
  const viewers = snapshot?.viewers ?? []
  if (viewers.length === 0) return undefined
  return { count: viewers.length, list: join(viewers), contended: snapshot?.state === "contended" }
}
