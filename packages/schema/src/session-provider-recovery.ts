export * as SessionProviderRecovery from "./session-provider-recovery"

import { Schema } from "effect"
import { Event } from "./event"
import { Model } from "./model"
import { DateTimeUtcFromMillis } from "./schema"
import { SessionMessage } from "./session-message"

export const Info = Schema.Struct({
  attemptID: Event.ID,
  assistantMessageID: SessionMessage.ID,
  model: Model.Ref,
  startedAt: DateTimeUtcFromMillis,
  dispatchedAt: Schema.optional(DateTimeUtcFromMillis),
  toolProtocol: Schema.Boolean,
}).annotate({ identifier: "Session.ProviderRecovery" })
export interface Info extends Schema.Schema.Type<typeof Info> {}
