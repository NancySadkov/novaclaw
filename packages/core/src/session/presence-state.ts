export * as SessionPresenceState from "./presence-state"

import type { SessionPresence } from "@novaclaw/schema/session-presence"


export const HEARTBEAT_SECONDS = 10

export const VIEWER_TTL_SECONDS = 40

const TTL_MS = VIEWER_TTL_SECONDS * 1000

export interface Record {
  readonly viewerID: string
  readonly kind: SessionPresence.ViewerKind
  readonly label: string
  readonly attachedAt: number
  readonly lastSeenAt: number
  readonly writing: boolean
}

export interface Room {
  readonly records: ReadonlyArray<Record>
  readonly control?: string
  readonly handoff?: SessionPresence.Handoff
}

export const empty: Room = { records: [] }

export const isEmpty = (room: Room) => room.records.length === 0

export interface ReportInput {
  readonly viewerID: string
  readonly kind: SessionPresence.ViewerKind
  readonly label: string
  readonly writing?: boolean
}

const bySeniority = (a: Record, b: Record) =>
  a.attachedAt - b.attachedAt || (a.viewerID < b.viewerID ? -1 : a.viewerID > b.viewerID ? 1 : 0)

const settle = (room: Room, now: number): Room => {
  const live = room.records.filter((record) => now - record.lastSeenAt <= TTL_MS).sort(bySeniority)
  if (live.length === 0) return { records: [] }
  if (room.control !== undefined && live.some((record) => record.viewerID === room.control)) {
    return { records: live, control: room.control, ...(room.handoff ? { handoff: room.handoff } : {}) }
  }
  const successor = live[0]!
  const departed = room.records.find((record) => record.viewerID === room.control)
  if (room.control === undefined) return { records: live, control: successor.viewerID }
  return {
    records: live,
    control: successor.viewerID,
    handoff: {
      fromViewerID: room.control,
      ...(departed ? { fromLabel: departed.label } : {}),
      toViewerID: successor.viewerID,
      toLabel: successor.label,
      at: now,
      reason: "succession",
    },
  }
}

export const report = (room: Room, input: ReportInput, now: number): Room => {
  const existing = room.records.find((record) => record.viewerID === input.viewerID)
  const next: Record = {
    viewerID: input.viewerID,
    kind: input.kind,
    label: input.label,
    attachedAt: existing?.attachedAt ?? now,
    lastSeenAt: now,
    writing: input.writing ?? false,
  }
  const records = existing
    ? room.records.map((record) => (record.viewerID === input.viewerID ? next : record))
    : [...room.records, next]
  return settle({ ...room, records }, now)
}

export const detach = (room: Room, viewerID: string, now: number): Room =>
  settle(
    {
      ...room,
      records: room.records.map((record) =>
        record.viewerID === viewerID ? { ...record, lastSeenAt: now - TTL_MS - 1 } : record,
      ),
    },
    now,
  )

export const claim = (room: Room, viewerID: string, now: number): Room => {
  const settled = settle(room, now)
  const claimer = settled.records.find((record) => record.viewerID === viewerID)
  if (!claimer) return settled
  if (settled.control === viewerID) return settled
  const previous = settled.records.find((record) => record.viewerID === settled.control)
  return {
    records: settled.records,
    control: viewerID,
    handoff: {
      ...(settled.control !== undefined ? { fromViewerID: settled.control } : {}),
      ...(previous ? { fromLabel: previous.label } : {}),
      toViewerID: viewerID,
      toLabel: claimer.label,
      at: now,
      reason: "claimed",
    },
  }
}

export const expire = (room: Room, now: number): Room => settle(room, now)

export const derive = (room: Room, now: number): SessionPresence.Snapshot => {
  const settled = settle(room, now)
  const viewers = settled.records.map((record) => ({
    viewerID: record.viewerID,
    kind: record.kind,
    label: record.label,
    attachedAt: record.attachedAt,
    writing: record.writing,
  }))
  if (viewers.length === 0) return { state: "unattended", viewers: [] }
  const contended =
    viewers.length > 1 && viewers.some((viewer) => viewer.writing && viewer.viewerID !== settled.control)
  return {
    state: viewers.length === 1 ? "solo" : contended ? "contended" : "watched",
    viewers,
    ...(settled.control !== undefined ? { control: settled.control } : {}),
    ...(settled.handoff ? { handoff: settled.handoff } : {}),
  }
}

export const sameSnapshot = (a: SessionPresence.Snapshot, b: SessionPresence.Snapshot) =>
  JSON.stringify(a) === JSON.stringify(b)
