import { Config } from "@/config/config"
import { Config as ConfigV2 } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Effect, Schema } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { mutateConfig } from "./config-mutation"

export const configHandlers = HttpApiBuilder.group(InstanceHttpApi, "config", (handlers) =>
  Effect.gen(function* () {
    const configSvc = yield* Config.Service

    const get = Effect.fn("ConfigHttpApi.get")(function* () {
      const base = (yield* configSvc.get()) as Record<string, unknown>
      return Schema.decodeUnknownSync(ConfigV2.Info)(yield* ConfigStoreWrite.overlay(base, "settings"))
    })

    const update = Effect.fn("ConfigHttpApi.update")(function* (ctx) {
      return yield* mutateConfig({ request: ctx.request, payload: ctx.payload, readView: "instance" })
    })

    return handlers.handle("get", get).handle("update", update)
  }),
)
