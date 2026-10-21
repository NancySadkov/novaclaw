import { Auth } from "@/auth"

import { Log } from "@novaclaw/schema/log"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { RootHttpApi } from "../api"
import { ClientLog } from "./client-log"
import { LogInput } from "../groups/control"
import { ProviderV2 } from "@novaclaw/core/provider"

export const controlHandlers = HttpApiBuilder.group(RootHttpApi, "control", (handlers) =>
  Effect.gen(function* () {
    const auth = yield* Auth.Service

    const authSet = Effect.fn("ControlHttpApi.authSet")(function* (ctx: {
      params: { providerID: ProviderV2.ID }
      payload: Auth.Info
    }) {
      yield* auth.set(ctx.params.providerID, ctx.payload).pipe(Effect.orDie)
      return true
    })

    const authRemove = Effect.fn("ControlHttpApi.authRemove")(function* (ctx: {
      params: { providerID: ProviderV2.ID }
    }) {
      yield* auth.remove(ctx.params.providerID).pipe(Effect.orDie)
      return true
    })

    const log = Effect.fn("ControlHttpApi.log")(function* (ctx: { payload: typeof LogInput.Type }) {
      const key =
        ctx.payload.level === "debug"
          ? "client.log.debug"
          : ctx.payload.level === "info"
            ? "client.log.info"
            : ctx.payload.level === "warn"
              ? "client.log.warn"
              : "client.log.error"
      const suppressed = ClientLog.limiter.admit()
      if (suppressed === undefined) return false
      const fields = ClientLog.extra(ctx.payload.extra)
      yield* Log.event(key, {
        "client.service": ClientLog.service(ctx.payload.service),
        "client.message": ClientLog.truncate(ctx.payload.message, ClientLog.MAX_MESSAGE_CHARS),
      }).pipe(
        Effect.annotateLogs({
          ...fields.annotations,
          ...(fields.dropped === 0 ? {} : { [ClientLog.DROPPED_ATTRIBUTE]: String(fields.dropped) }),
          ...(suppressed === 0 ? {} : { [`${ClientLog.DROPPED_ATTRIBUTE}.rate`]: String(suppressed) }),
        }),
      )
      return true
    })

    return handlers.handle("authSet", authSet).handle("authRemove", authRemove).handle("log", log)
  }),
)
