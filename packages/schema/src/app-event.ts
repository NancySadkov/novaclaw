export * as AppEvent from "./app-event"

import { Schema } from "effect"
import { Event } from "./event"

export const Registered = Event.define({
  type: "app.registered",
  schema: {
    id: Schema.String,
    title: Schema.String,
  },
})

export const Definitions = Event.inventory(Registered)
