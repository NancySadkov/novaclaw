export * as SessionRecordEvent from "./session-record-event"

import { Schema } from "effect"
import { define, inventory } from "./event"
import { Session } from "./session"
import { SessionID } from "./session-id"
import { Delivery } from "./session-delivery"
import { DateTimeUtcFromMillis } from "./schema"
import { Prompt } from "./prompt"
import { SessionMessage } from "./session-message"


const options = {
  durable: {
    aggregate: "sessionID",
    version: 2,
  },
} as const

export const OpeningPrompt = Schema.Struct({
  messageID: SessionMessage.ID,
  prompt: Prompt,
  delivery: Delivery,
  timestamp: DateTimeUtcFromMillis,
})
export type OpeningPrompt = typeof OpeningPrompt.Type

export const Created = define({
  type: "session.created",
  ...options,
  schema: {
    sessionID: SessionID,
    info: Session.Info,
    openingPrompt: Schema.optional(OpeningPrompt),
  },
})

export const Updated = define({
  type: "session.updated",
  ...options,
  schema: {
    sessionID: SessionID,
    info: Session.Info,
    clearArchived: Schema.optional(Schema.Boolean),
  },
})

export const Deleted = define({
  type: "session.deleted",
  ...options,
  schema: {
    sessionID: SessionID,
    info: Session.Info,
  },
})

export const Error = define({
  type: "session.error",
  schema: {
    sessionID: Schema.optional(SessionID),
    error: Schema.Unknown,
  },
})

export const Definitions = inventory(Created, Updated, Deleted, Error)
