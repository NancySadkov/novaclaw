import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { Database } from "@novaclaw/core/database/database"
import { InstanceClock } from "@novaclaw/core/instance-clock"
import { InvalidRequestError } from "@novaclaw/protocol/errors"
import { ClockApi, handlerLayer } from "../handler-api"

export const ClockHandler = handlerLayer(
  HttpApiBuilder.group(ClockApi, "server.clock", (handlers) =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const state = Effect.gen(function* () {
        const offset = yield* InstanceClock.offset(db)
        return { now: Date.now() + offset, simulated: offset !== 0 }
      })
      return handlers.handle("clock.get", () => state).handle("clock.set", (ctx) =>
        Effect.gen(function* () {
          if (!InstanceClock.isAllowed())
            return yield* Effect.fail(
              new InvalidRequestError({
                kind: "clock_not_simulated",
                message: "this instance lives by the real time; only one started with --simulated-clock can be moved",
              }),
            )
          yield* InstanceClock.set(db, ctx.payload.at ?? undefined)
          return yield* state
        }),
      )
    }),
  ),
)
