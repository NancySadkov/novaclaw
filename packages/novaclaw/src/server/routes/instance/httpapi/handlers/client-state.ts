import { ClientState } from "@novaclaw/core/client-state/client-state"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { InvalidRequestError } from "../errors"

const asRequestError = (error: ClientState.ClientStateError) => new InvalidRequestError({ message: error.message })

export const clientStateHandlers = HttpApiBuilder.group(InstanceHttpApi, "clientState", (handlers) =>
  Effect.gen(function* () {
    const store = yield* ClientState.Service
    return handlers
      .handle(
        "clientStateRead",
        Effect.fn("ClientStateHttpApi.read")(function* (ctx) {
          return yield* store.read(ctx.params.scope).pipe(Effect.mapError(asRequestError))
        }),
      )
      .handle(
        "clientStateWrite",
        Effect.fn("ClientStateHttpApi.write")(function* (ctx) {
          yield* store.write(ctx.params.scope, ctx.params.key, ctx.payload.value).pipe(Effect.mapError(asRequestError))
          return true
        }),
      )
      .handle(
        "clientStateRemove",
        Effect.fn("ClientStateHttpApi.remove")(function* (ctx) {
          yield* store.remove(ctx.params.scope, ctx.params.key).pipe(Effect.mapError(asRequestError))
          return true
        }),
      )
  }),
)
