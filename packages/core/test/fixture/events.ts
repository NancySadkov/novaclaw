import { Effect } from "effect"
import { EventV2 } from "@novaclaw/core/event"

const SUBSCRIBER_CAPACITY = 256

export const subscribeNow = <D extends EventV2.Definition>(definition: D) =>
  Effect.gen(function* () {
    const events = yield* EventV2.Service
    return yield* EventV2.subscribeBounded(events, definition, SUBSCRIBER_CAPACITY)
  })
