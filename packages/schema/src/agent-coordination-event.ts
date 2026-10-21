export * as AgentCoordinationEvent from "./agent-coordination-event"

import { Schema } from "effect"
import { Event } from "./event"

export const Updated = Event.define({
  type: "agent.coordination.updated",
  schema: {
    agent: Schema.String,
    title: Schema.String,
    task: Schema.String,
  },
})

export const Removed = Event.define({
  type: "agent.coordination.removed",
  schema: {
    agent: Schema.String,
  },
})

export const Definitions = Event.inventory(Updated, Removed)
