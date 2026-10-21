export * as AgentConfigStore from "./agent-config-store"

import { Context, Effect, Layer, Schema } from "effect"
import { ConfigStoreFactory } from "./config-store-factory"
import { Database } from "./database/database"
import { makeGlobalNode } from "./effect/app-node"
import { AgentConfigTable, AgentSettingTable } from "./agent-config/sql"
import { ConfigAgent } from "./config/agent"
import { AvatarAssignment } from "./agent/avatar-assignment"
import { Nudge } from "./nudge"
import { AgentV2 } from "./agent"

const DEFAULT_AGENT_KEY = "default_agent"

export interface Interface {
  readonly agents: () => Effect.Effect<Record<string, ConfigAgent.Info[]>>
  readonly configured: () => Effect.Effect<Record<string, ConfigAgent.Info[]>>
  readonly setLayers: (name: string, layers: ConfigAgent.Info[]) => Effect.Effect<void>
  readonly removeAgent: (name: string) => Effect.Effect<void>
  readonly getDefault: () => Effect.Effect<string | undefined>
  readonly setDefault: (name: string) => Effect.Effect<void>
  readonly clearDefault: () => Effect.Effect<void>
  readonly setDefaultIfEmpty: (name: string) => Effect.Effect<void>
  readonly isEmpty: () => Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/AgentConfigStore") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const agents = ConfigStoreFactory.makeLayeredStore<ConfigAgent.Info>({
      db,
      table: AgentConfigTable,
      keyColumn: AgentConfigTable.name,
      keyName: "name",
      decode: Schema.decodeUnknownExit(Schema.Array(ConfigAgent.Info)),
      report: { kind: "agent", table: "agent_config" },
    })
    const settings = ConfigStoreFactory.makeKeyValueStore<string>({
      db,
      table: AgentSettingTable,
      keyColumn: AgentSettingTable.key,
    })

    return Service.of({
      agents: Effect.fn("AgentConfigStore.agents")(function* () {
        return yield* agents.all()
      }),
      configured: Effect.fn("AgentConfigStore.configured")(function* () {
        const stored = yield* agents.all()
        const configured: Record<string, ConfigAgent.Info[]> = {}
        const defaults = Nudge.defaults()
        for (const [name, layers] of Object.entries(stored)) {
          const folded = fold(layers)
          if (!folded || folded.kind === "human" || folded.kind === "chat" || folded.shortChat)
            configured[name] = layers
          else
            configured[name] = [
              ...layers.slice(0, -1),
              Schema.decodeUnknownSync(ConfigAgent.Info)({
                ...layers.at(-1)!,
                nudges: Nudge.withDefaults(folded.nudges),
              }),
            ]
        }
        if (configured.nova === undefined)
          configured.nova = [Schema.decodeUnknownSync(ConfigAgent.Info)({ nudges: defaults })]
        return configured
      }),
      setLayers: Effect.fn("AgentConfigStore.setLayers")(function* (name, layers) {
        yield* agents.setLayers(name, layers)
        yield* Effect.promise(() => AvatarAssignment.reactivate(name))
      }),
      removeAgent: Effect.fn("AgentConfigStore.removeAgent")(function* (name) {
        yield* agents.remove(name)
      }),
      getDefault: Effect.fn("AgentConfigStore.getDefault")(function* () {
        return yield* settings.get(DEFAULT_AGENT_KEY)
      }),
      setDefault: Effect.fn("AgentConfigStore.setDefault")(function* (name) {
        yield* settings.set(DEFAULT_AGENT_KEY, name)
      }),
      clearDefault: Effect.fn("AgentConfigStore.clearDefault")(function* () {
        yield* settings.remove(DEFAULT_AGENT_KEY)
      }),
      setDefaultIfEmpty: Effect.fn("AgentConfigStore.setDefaultIfEmpty")(function* (name) {
        yield* settings.setIfAbsent(DEFAULT_AGENT_KEY, name)
      }),
      isEmpty: Effect.fn("AgentConfigStore.isEmpty")(function* () {
        return yield* agents.isEmpty()
      }),
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Database.defaultLayer))

export const paused = (store: Pick<Interface, "agents">): Effect.Effect<ReadonlySet<string>> =>
  store.agents().pipe(Effect.map(AgentV2.effectivePausedFromStored))

export const fold = (layers: readonly ConfigAgent.Info[]): ConfigAgent.Info | undefined =>
  layers.length === 0 ? undefined : layers.reduce((carry, layer) => ({ ...carry, ...layer }) as ConfigAgent.Info)

export const repinModelWhere = (
  layers: readonly ConfigAgent.Info[],
  matches: (ref: string) => boolean,
  replacement: string | undefined,
): ConfigAgent.Info[] | undefined => {
  const folded = fold(layers)
  if (folded === undefined) return undefined
  if (!(folded.model !== undefined && matches(folded.model))) return undefined
  const stripped = layers.map((layer) => {
    const { model: _model, ...rest } = layer as unknown as Record<string, unknown>
    return rest
  })
  const next =
    replacement === undefined ? stripped : [...stripped.slice(0, -1), { ...stripped.at(-1), model: replacement }]
  return next.map((layer) => Schema.decodeUnknownSync(ConfigAgent.Info)(layer))
}

export const repinModel = (
  layers: readonly ConfigAgent.Info[],
  ref: string,
  replacement: string | undefined,
): ConfigAgent.Info[] | undefined => repinModelWhere(layers, (named) => named === ref, replacement)

export const retire = (store: Interface, name: string): Effect.Effect<void> =>
  store.removeAgent(name).pipe(Effect.andThen(Effect.promise(() => AvatarAssignment.retire(name))))

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
