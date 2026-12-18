export * as SessionStatusEvent from "./session-status-event"

import { Schema } from "effect"
import { optional } from "./schema"
import { Event } from "./event"
import { NonNegativeInt } from "./schema"
import { SessionID } from "./session-id"
import { SessionMessage } from "./session-message"

export const Info = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("idle"),
  }),
  Schema.Struct({
    type: Schema.Literal("retry"),
    attempt: NonNegativeInt,
    message: Schema.String,
    action: optional(
      Schema.Struct({
        reason: Schema.String,
        provider: Schema.String,
        title: Schema.String,
        message: Schema.String,
        label: Schema.String,
        link: optional(Schema.String),
      }),
    ),
    next: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("busy"),
    timing: optional(Schema.suspend(() => SessionMessage.TurnTiming)),
    writing: optional(
      Schema.Struct({
        name: Schema.String,
        target: optional(Schema.String),
        chars: NonNegativeInt,
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("waiting"),
    message: Schema.String,
    next: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("exited"),
  }),
]).annotate({ identifier: "SessionStatus" })
export type Info = Schema.Schema.Type<typeof Info>

const SETTLED: ReadonlySet<Info["type"]> = new Set(["idle", "exited"])

export const settled = (status: { readonly type: Info["type"] } | Info["type"]): boolean =>
  SETTLED.has(typeof status === "string" ? status : status.type)

export const Status = Event.define({
  type: "session.status",
  identifier: "SessionStatusEvent",
  schema: {
    sessionID: SessionID,
    status: Info,
  },
})

export const Definitions = Event.inventory(Status)
