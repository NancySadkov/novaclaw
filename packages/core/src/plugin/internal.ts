export * as PluginInternal from "./internal"

import { makeLocationNode } from "../effect/app-node"
import { httpClient } from "../effect/app-node-platform"
import type { HostPluginContext as PluginContext } from "@novaclaw/plugin/v2/effect"
import { Effect, Layer, Scope } from "effect"
import { AgentV2 } from "../agent"
import { Catalog } from "../catalog"
import { AgentConfigStore } from "../agent-config-store"
import { CatalogStore } from "../catalog-store"
import { CommandConfigStore } from "../command-config-store"
import { ReferenceConfigStore } from "../reference-config-store"
import { SettingsConfigStore } from "../settings-config-store"
import { CommandV2 } from "../command"
import { Config } from "../config"
import { ConfigAgentPlugin } from "../config/plugin/agent"
import { ConfigCommandPlugin } from "../config/plugin/command"
import { ConfigExternalPlugin } from "../config/plugin/external"
import { ConfigProviderPlugin } from "../config/plugin/provider"
import { ConfigReferencePlugin } from "../config/plugin/reference"
import { EventV2 } from "../event"
import { FileSystem } from "../filesystem"
import { FSUtil } from "../fs-util"
import { Global } from "../global"
import { Integration } from "../integration"
import { Location } from "../location"
import { ModelsDev } from "../models-dev"
import { PluginV2 } from "../plugin"
import { Reference } from "../reference"
import { State } from "../state"
import { FetchHttpClient } from "effect/unstable/http"
import { AgentPlugin } from "./agent"
import { CommandPlugin } from "./command"
import { ModelsDevPlugin } from "./models-dev"
import { VariantPlugin } from "./variant"

export type Requirements =
  | AgentConfigStore.Service
  | CatalogStore.Service
  | CommandConfigStore.Service
  | Config.Service
  | FSUtil.Service
  | Global.Service
  | Location.Service
  | ModelsDev.Service
  | ReferenceConfigStore.Service

export const CAPABILITIES = [
  "agent",
  "agentConfigStore",
  "catalog",
  "catalogStore",
  "command",
  "commandConfigStore",
  "config",
  "event",
  "fsUtil",
  "global",
  "integration",
  "location",
  "modelsDev",
  "reference",
  "referenceConfigStore",
] as const

export type Capability = (typeof CAPABILITIES)[number]

export const CAPABILITY_SERVICE: Readonly<Record<Capability, string>> = {
  agent: "AgentV2",
  agentConfigStore: "AgentConfigStore",
  catalog: "Catalog",
  catalogStore: "CatalogStore",
  command: "CommandV2",
  commandConfigStore: "CommandConfigStore",
  config: "Config",
  event: "EventV2",
  fsUtil: "FSUtil",
  global: "Global",
  integration: "Integration",
  location: "Location",
  modelsDev: "ModelsDev",
  reference: "Reference",
  referenceConfigStore: "ReferenceConfigStore",
}

export interface Plugin<R = never> {
  readonly id: string
  readonly capabilities: readonly Capability[]
  readonly effect: (context: PluginContext) => Effect.Effect<void, never, R | Scope.Scope>
}

export function define<R>(plugin: Plugin<R>) {
  return plugin
}

const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const catalogStore = yield* CatalogStore.Service
    const plugin = yield* PluginV2.Service
    const config = yield* Config.Service
    const location = yield* Location.Service
    const modelsDev = yield* ModelsDev.Service
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const agentConfigStore = yield* AgentConfigStore.Service
    const commandConfigStore = yield* CommandConfigStore.Service
    const referenceConfigStore = yield* ReferenceConfigStore.Service
    const add = <R extends Requirements | Scope.Scope>(input: Plugin<R>) => {
      const loaded = {
        id: input.id,
        capabilities: input.capabilities,
        effect: (context: PluginContext) =>
          input
            .effect(context)
            .pipe(
              Effect.provideService(CatalogStore.Service, catalogStore),
              Effect.provideService(Config.Service, config),
              Effect.provideService(Location.Service, location),
              Effect.provideService(ModelsDev.Service, modelsDev),
              Effect.provideService(FSUtil.Service, fs),
              Effect.provideService(Global.Service, global),
              Effect.provideService(AgentConfigStore.Service, agentConfigStore),
              Effect.provideService(CommandConfigStore.Service, commandConfigStore),
              Effect.provideService(ReferenceConfigStore.Service, referenceConfigStore),
            ),
      }
      return plugin.add(PluginV2.ID.make(loaded.id), loaded.effect, {
        capabilities: loaded.capabilities,
        source: "internal",
      })
    }

    yield* State.batch(
      Effect.gen(function* () {
        yield* add(ConfigReferencePlugin.Plugin)
        yield* add(AgentPlugin.Plugin)
        yield* add(CommandPlugin.Plugin)
        yield* add(ModelsDevPlugin)
        yield* add(ConfigAgentPlugin.Plugin)
        yield* add(ConfigCommandPlugin.Plugin)
        yield* add(ConfigExternalPlugin.Plugin)
        yield* add(ConfigProviderPlugin.Plugin)
        yield* add(VariantPlugin.Plugin)
      }),
    ).pipe(
      Effect.andThen(plugin.markReady),
      Effect.withSpan("PluginInternal.boot"),
      Effect.forkScoped({ startImmediately: true }),
    )
  }),
)

export const locationLayer = layer.pipe(
  Layer.provideMerge(PluginV2.locationLayer),
  Layer.provideMerge(Config.locationLayer),
  Layer.provideMerge(FileSystem.locationLayer),
  Layer.provideMerge(FetchHttpClient.layer),
)

export const node = makeLocationNode({
  name: "plugin-internal",
  layer,
  deps: [
    AgentConfigStore.node,
    Catalog.node,
    CatalogStore.node,
    CommandConfigStore.node,
    ReferenceConfigStore.node,
    SettingsConfigStore.node,
    CommandV2.node,
    PluginV2.node,
    Integration.node,
    AgentV2.node,
    Config.node,
    Location.node,
    ModelsDev.node,
    EventV2.node,
    FSUtil.node,
    FileSystem.node,
    Global.node,
    httpClient,
    Reference.node,
  ],
})
