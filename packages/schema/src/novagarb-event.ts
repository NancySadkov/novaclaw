export * as NovaGarbEvent from "./novagarb-event"

import { Schema } from "effect"
import { Event } from "./event"

export const StatusChanged = Event.define({
  type: "novagarb.status.changed",
  schema: {
    state: Schema.Literals(["off", "connected", "unavailable"]),
  },
})

export const Definitions = Event.inventory(StatusChanged)
