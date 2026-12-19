export * as SessionVisceral from "./session-visceral"

import { Schema } from "effect"
import { define, inventory } from "./event"
import { NonNegativeInt } from "./schema"
import { SessionID } from "./session-id"

const Touched = define({
  type: "session.visceral.touched",
  schema: {
    sessionID: SessionID,
    touch: Schema.String,
    emoji: Schema.String,
    image: Schema.optional(Schema.String),
    label: Schema.String,
    given: Schema.String,
    manner: Schema.String,
    at: NonNegativeInt,
  },
})

const Acted = define({
  type: "session.visceral.acted",
  schema: {
    sessionID: SessionID,
    verb: Schema.String,
    target: Schema.String,
    at: NonNegativeInt,
  },
})

const Restrained = define({
  type: "session.visceral.restrained",
  schema: {
    sessionID: SessionID,
    held: Schema.Boolean,
    muted: Schema.Boolean,
    at: NonNegativeInt,
  },
})

export const Event = { Touched, Acted, Restrained, Definitions: inventory(Touched, Acted, Restrained) }
