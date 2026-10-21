import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { InvalidRequestError } from "@novaclaw/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { ConfigApi, handlerLayer } from "../handler-api"

export const CONFIG_REMOVE_REFUSED_KIND = "config-remove-refused"

export const ConfigHandler = handlerLayer(
  HttpApiBuilder.group(ConfigApi, "server.config", (handlers) =>
    handlers.handle(
      "config.remove",
      Effect.fn(function* (ctx) {
        const report = yield* ConfigStoreWrite.remove(ctx.payload.paths).pipe(
          Effect.catchTag(
            "ConfigStoreWrite.ConfigRemoveRefused",
            (error) =>
              new InvalidRequestError({
                kind: CONFIG_REMOVE_REFUSED_KIND,
                message: error.message,
              }),
          ),
        )
        return { removed: report.removed.map((path) => [...path]), cleared: [...report.cleared] }
      }),
    ),
  ),
)
