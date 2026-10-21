export * as SessionPresence from "./session-presence"

import { Schema } from "effect"
import { define, inventory } from "./event"
import { NonNegativeInt, optional } from "./schema"
import { SessionID } from "./session-id"


export const ViewerKind = Schema.Literals(["human", "agent", "peer"])
export type ViewerKind = typeof ViewerKind.Type

export const Viewer = Schema.Struct({
  viewerID: Schema.String,
  kind: ViewerKind,
  label: Schema.String,
  attachedAt: NonNegativeInt,
  writing: Schema.Boolean,
}).annotate({ identifier: "SessionPresenceViewer" })
export type Viewer = typeof Viewer.Type

export const Handoff = Schema.Struct({
  fromViewerID: optional(Schema.String),
  fromLabel: optional(Schema.String),
  toViewerID: Schema.String,
  toLabel: Schema.String,
  at: NonNegativeInt,
  reason: Schema.Literals(["claimed", "succession"]),
}).annotate({ identifier: "SessionPresenceHandoff" })
export type Handoff = typeof Handoff.Type

export const State = Schema.Literals(["unattended", "solo", "watched", "contended"])
export type State = typeof State.Type

export const Snapshot = Schema.Struct({
  state: State,
  viewers: Schema.Array(Viewer),
  control: optional(Schema.String),
  handoff: optional(Handoff),
}).annotate({ identifier: "SessionPresenceSnapshot" })
export type Snapshot = typeof Snapshot.Type

const Updated = define({
  type: "session.presence.updated",
  schema: {
    sessionID: SessionID,
    presence: Snapshot,
  },
})

export const Event = { Updated, Definitions: inventory(Updated) }
