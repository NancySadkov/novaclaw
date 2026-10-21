import { Reference } from "@novaclaw/core/reference"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { ReferenceApi, handlerLayer } from "../handler-api"
import { response } from "../location"

export const ReferenceHandler = handlerLayer(
  HttpApiBuilder.group(ReferenceApi, "server.reference", (handlers) =>
    handlers
      .handle("reference.list", () => response(Reference.Service.use((reference) => reference.list())))
      .handle(
        "reference.remove",
        Effect.fn(function* (ctx) {
          const store = yield* ReferenceConfigStore.Service
          yield* store.removeReference(ctx.params.name)
        }),
      ),
  ),
)
