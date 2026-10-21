export * as SessionInterruptNotice from "./interrupt-notice"

import { DateTime, Effect, type Layer } from "effect"
import { EventV2 } from "../event"
import { Location } from "../location"
import type { LocationError, LocationServices } from "../location-services"
import { SessionEvent } from "./event"
import { SessionMessage } from "./message"
import { SessionSchema } from "./schema"
import type { SessionStore } from "./store"
import type { SessionExecutionAttempt } from "./execution-attempt"

export const settleProvider = (input: {
  readonly events: EventV2.Interface
  readonly attempts: SessionExecutionAttempt.Interface
  readonly lease: SessionExecutionAttempt.Lease
  readonly sessionID: SessionSchema.ID
  readonly located: Layer.Layer<LocationServices, LocationError>
}) =>
  Effect.gen(function* () {
    const recovery = yield* input.attempts.providerRecovery(input.lease)
    if (!recovery) return
    const timestamp = yield* DateTime.now
    yield* Location.Service.use((location) =>
      input.events.publish(
        SessionEvent.ProviderAttempt.Settled,
        {
          sessionID: input.sessionID,
          timestamp,
          attemptID: recovery.attemptID,
          outcome: "interrupted",
        },
        {
          location: new Location.Info({
            directory: location.directory,
            ...(location.workspaceID ? { workspaceID: location.workspaceID } : {}),
            root: location.root,
            origin: location.origin,
          }),
        },
      ),
    )
    yield* input.attempts.providerSettled(input.lease, recovery.attemptID)
  }).pipe(Effect.provide(input.located), Effect.ignore)

export const publish = (input: {
  readonly events: EventV2.Interface
  readonly store: SessionStore.Interface
  readonly sessionID: SessionSchema.ID
  readonly located: Layer.Layer<LocationServices, LocationError>
}) =>
  Effect.gen(function* () {
    const context = yield* input.store.context(input.sessionID)
    if (context.at(-1)?.type !== "user") return
    const timestamp = yield* DateTime.now
    yield* Location.Service.use((location) =>
      input.events.publish(
        SessionEvent.Synthetic,
        {
          sessionID: input.sessionID,
          messageID: SessionMessage.ID.create(),
          timestamp,
          text: "You stopped this turn.",
        },
        {
          location: new Location.Info({
            directory: location.directory,
            ...(location.workspaceID ? { workspaceID: location.workspaceID } : {}),
            root: location.root,
            origin: location.origin,
          }),
        },
      ),
    )
    // Best-effort throughout: a transcript note must never fail a drain that is already being torn
    // down, and the interruption is recorded in the ledger either way.
  }).pipe(Effect.provide(input.located), Effect.ignore)
