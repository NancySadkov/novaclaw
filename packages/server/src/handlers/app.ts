import { AppEvent } from "@novaclaw/schema/app-event"
import { AppRegistry } from "@novaclaw/core/app-registry"
import { EventV2 } from "@novaclaw/core/event"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { AppApi, handlerLayer } from "../handler-api"


export const AppHandler = handlerLayer(
  HttpApiBuilder.group(AppApi, "server.app", (handlers) =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      return handlers.handle(
        "app.remove",
        Effect.fn(function* (ctx) {
          const removed = yield* Effect.promise(() => AppRegistry.removeApp(ctx.params.id))
          if (removed)
            yield* events.publish(AppEvent.Registered, { id: ctx.params.id, title: "" }).pipe(Effect.ignore)
        }),
      )
    }),
  ),
)
