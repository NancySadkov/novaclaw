export * as SessionChanges from "./changes"

import type { Revert } from "@novaclaw/schema/revert"
import type { SessionMessage } from "./message"
import type { Session } from "@novaclaw/schema/session"


export interface Boundaries {
  readonly from?: string
  readonly to?: string
}

export const boundaries = (messages: readonly SessionMessage.Message[]): Boundaries => {
  let from: string | undefined
  let to: string | undefined
  for (const message of messages) {
    if (message.type !== "assistant") continue
    if (from === undefined && message.snapshot?.start) from = message.snapshot.start
    if (message.snapshot?.end) to = message.snapshot.end
  }
  return { from, to }
}

type Summary = Session.ChangesSummary

export const summary = (
  diffs: readonly Revert.FileDiff[],
  boundary?: { readonly from?: string; readonly to?: string; readonly complete?: boolean },
): Summary => ({
  additions: diffs.reduce((sum, item) => sum + item.additions, 0),
  deletions: diffs.reduce((sum, item) => sum + item.deletions, 0),
  files: diffs.length,
  diffs: diffs.map((item) => ({
    file: item.path as string,
    ...(item.patch === undefined ? {} : { patch: item.patch }),
    ...(item.patchUnavailableReason === undefined ? {} : { patchUnavailableReason: item.patchUnavailableReason }),
    additions: item.additions,
    deletions: item.deletions,
    status: item.status,
  })),
  ...(boundary?.from === undefined ? {} : { from: boundary.from }),
  ...(boundary?.to === undefined ? {} : { to: boundary.to }),
  complete: boundary?.complete ?? true,
})

export const incomplete = (current?: Summary): Summary => ({
  additions: current?.additions ?? 0,
  deletions: current?.deletions ?? 0,
  files: current?.files ?? 0,
  ...(current?.diffs === undefined ? {} : { diffs: current.diffs }),
  ...(current?.from === undefined ? {} : { from: current.from }),
  ...(current?.to === undefined ? {} : { to: current.to }),
  complete: false,
})

export const equal = (a: Summary | undefined, b: Summary | undefined): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
