import type { Event as SDKEvent } from "@novaclaw/sdk/v2/types"
import type { Registration } from "./registration.js"

export type EventMap = {
  [Item in SDKEvent as Item["type"]]: Item
}

export type EventType = keyof EventMap

export interface EventHooks {
  readonly subscribe: <Type extends EventType>(
    type: Type,
    handler: (event: EventMap[Type]) => Promise<void>,
  ) => Promise<Registration>
}
