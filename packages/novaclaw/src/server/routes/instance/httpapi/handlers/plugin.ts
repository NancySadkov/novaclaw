import { Location } from "@novaclaw/core/location"
import { LocationServiceMap } from "@novaclaw/core/location-services"
import { PluginV2 } from "@novaclaw/core/plugin"
import { AbsolutePath } from "@novaclaw/core/schema"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"

export const pluginHandlers = HttpApiBuilder.group(InstanceHttpApi, "plugin", (handlers) =>
  Effect.gen(function* () {
    const locations = yield* LocationServiceMap.Service

    return handlers.handle(
      "list",
      Effect.fn("PluginHttpApi.list")(function* (ctx) {
        const directory = ctx.query.directory ?? process.cwd()
        return yield* Effect.gen(function* () {
          const plugin = yield* PluginV2.Service
          return yield* plugin.list
        }).pipe(Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory) }))))
      }),
    )
  }),
)
