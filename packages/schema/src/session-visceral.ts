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
    intensity: Schema.Finite,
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

export const Event = { Touched, Acted, Definitions: inventory(Touched, Acted) }
