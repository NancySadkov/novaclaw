export * as InstanceEvent from "./instance-event"

import { Schema } from "effect"
import { Event } from "./event"

export const Disposed = Event.define({ type: "server.instance.disposed", schema: { directory: Schema.String } })

export const Definitions = Event.inventory(Disposed)
