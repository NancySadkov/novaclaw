export * as ConfigExternalPlugin from "./external"

import type { Plugin as EffectPlugin } from "@novaclaw/plugin/v2/effect"
import type { Plugin as PromisePlugin } from "@novaclaw/plugin/v2/promise"
import { Log } from "@novaclaw/schema/log"
import { Effect, Schema } from "effect"
import { pathToFileURL } from "url"
import { Flag } from "../../flag/flag"
import { FSUtil } from "../../fs-util"
import { Global } from "../../global"
import { ConfigPluginGlob } from "./glob"
import { define } from "../../plugin/internal"
import { CAPABILITIES } from "../../plugin/internal"
import { PluginPromise } from "../../plugin/promise"

const PluginModule = Schema.Struct({
  default: Schema.Union([
    Schema.Struct({
      id: Schema.String,
      capabilities: Schema.optional(Schema.Array(Schema.String)),
      effect: Schema.declare<EffectPlugin["effect"]>(
        (input): input is EffectPlugin["effect"] => typeof input === "function",
      ),
    }),
    Schema.Struct({
      id: Schema.String,
      capabilities: Schema.optional(Schema.Array(Schema.String)),
      setup: Schema.declare<PromisePlugin["setup"]>(
        (input): input is PromisePlugin["setup"] => typeof input === "function",
      ),
    }),
  ]),
})

export const PLUGIN_GLOB = ConfigPluginGlob.PATTERN

export const Plugin = define({
  id: "config-plugin",
  capabilities: ["fsUtil", "global"],
  effect: Effect.fn(function* (ctx) {
    if (Flag.NOVACLAW_PURE) {
      yield* Log.event("plugin.external.skipped", {})
      return
    }
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    yield* Effect.gen(function* () {
      const discovered = yield* fs
        .glob(PLUGIN_GLOB, {
          cwd: global.config,
          absolute: true,
          include: "file",
          dot: true,
          symlink: true,
        })
        .pipe(Effect.orElseSucceed(() => []))
      discovered.sort()

      for (const file of discovered) {
        yield* Effect.gen(function* () {
          const entrypoint = pathToFileURL(file).href

          const mod = yield* Effect.tryPromise(() => import(entrypoint))
          const value = (yield* Schema.decodeUnknownEffect(PluginModule)(mod)).default
          const plugin = "effect" in value ? value : PluginPromise.fromPromise(value)
          const declared = value.capabilities
          const unknown = declared?.filter((name) => !(CAPABILITIES as readonly string[]).includes(name)) ?? []
          yield* Log.event("plugin.external.loaded", {
            "plugin.package": file,
            "plugin.id": plugin.id,
            "plugin.capabilities": declared === undefined ? "<undeclared>" : declared.join(",") || "<none>",
            "plugin.capabilities.unknown": unknown.join(",") || "<none>",
          })
          yield* ctx.plugin.add({
            id: plugin.id,
            capabilities: declared,
            effect: (host) => plugin.effect({ ...host, options: {} }),
          })
        }).pipe(
          Effect.tapCause((cause) =>
            Log.event("plugin.external.load.failed", {
              "plugin.package": file,
              "plugin.cause": Log.fault(cause),
            }),
          ),
          Effect.ignoreCause,
        )
      }
    // External discovery is part of initial boot. Returning only after glob/import/setup settles is
    // what gives Plugin.ready its promised meaning: the first turn cannot snapshot a catalogue before
    // an installed plugin has had a chance to register its tools or agents. Each file still has its
    // own fault boundary above, so one broken plugin is reported and does not block the rest.
    })
  }),
})
