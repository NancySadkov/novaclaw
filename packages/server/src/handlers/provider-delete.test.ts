import { describe, expect, test } from "bun:test"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { ConfigProvider } from "@novaclaw/core/config/provider"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Database } from "@novaclaw/core/database/database"
import { ProviderV2 } from "@novaclaw/core/provider"
import { ProviderRecovery } from "@novaclaw/core/session/runner/provider-recovery"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { Effect, Layer, Schema } from "effect"
import { Authorization } from "@novaclaw/protocol/middleware/authorization"
import { SchemaErrorMiddleware } from "@novaclaw/protocol/middleware/schema-error"
import { Api } from "../api"
import { providedBy } from "./provided-by"
import { LocationMiddleware } from "../location"
import { ProviderHandler } from "./provider"


const decodeProvider = Schema.decodeUnknownSync(ConfigProvider.Info)
const decodeAgent = Schema.decodeUnknownSync(ConfigAgent.Info)

const HOST = ProviderV2.ID.make("delete.test")
const OTHER = ProviderV2.ID.make("other.test")
const REF = `${HOST}/drop`
const REPLACEMENT = `${OTHER}/keep`

const database = Database.layerFromPath(":memory:")

const storesWith = (settings: Layer.Layer<SettingsConfigStore.Service>) =>
  Layer.mergeAll(
    database,
    CatalogStore.layer.pipe(Layer.provide(database)),
    AgentConfigStore.layer.pipe(Layer.provide(database)),
    settings,
  )

const realSettings = SettingsConfigStore.layer.pipe(Layer.provide(database))

const settingsRefusingDevices = (armed: { value: boolean }) =>
  Layer.effect(
    SettingsConfigStore.Service,
    Effect.gen(function* () {
      const real = yield* SettingsConfigStore.Service
      return SettingsConfigStore.Service.of({
        ...real,
        set: ((key: string, value: unknown) =>
          key === "devices" && armed.value
            ? Effect.die(new Error("devices write refused"))
            : real.set(key, value)) as typeof real.set,
      })
    }),
  ).pipe(Layer.provide(realSettings))

type RegisteredHandler = (request: {
  readonly params: Record<string, string>
  readonly query?: Record<string, string>
}) => Effect.Effect<unknown, unknown, any>

const middleware = Layer.mergeAll(
  Layer.succeed(LocationMiddleware, LocationMiddleware.of((effect) => effect as never)),
  Layer.succeed(Authorization, Authorization.of((effect) => effect as never)),
  Layer.succeed(SchemaErrorMiddleware, SchemaErrorMiddleware.of((effect) => effect as never)),
)

async function registeredHandler(endpoint: string): Promise<RegisteredHandler> {
  const context = await Effect.runPromise(
    Effect.scoped(Layer.build(providedBy(middleware)(ProviderHandler))).pipe(
      Effect.provide(middleware),
    ),
  )
  const key = (Api.groups as Record<string, { readonly key: string }>)["server.provider"]!.key
  const built = context.mapUnsafe.get(key) as {
    readonly handlers: Map<string, { readonly handler: RegisteredHandler }>
  }
  const item = built.handlers.get(endpoint)
  expect(item, `server.provider registered no handler for "${endpoint}" — the route would 404`).toBeDefined()
  return item!.handler
}

const seed = Effect.gen(function* () {
  const catalog = yield* CatalogStore.Service
  const agents = yield* AgentConfigStore.Service
  const settings = yield* SettingsConfigStore.Service
  yield* catalog.setLayers(OTHER, [
    decodeProvider({
      name: "Other",
      api: { type: "native", url: "https://other.test/v1", settings: {} },
      models: { keep: { name: "Keep" } },
    }),
  ])
  yield* catalog.setLayers(HOST, [
    decodeProvider({
      name: "Delete",
      api: { type: "native", url: "https://delete.test/v1", settings: {} },
      models: { drop: { name: "Drop" }, keep: { name: "Keep" } },
    }),
  ])
  yield* catalog.setDefault(REPLACEMENT)
  yield* agents.setLayers("officer", [decodeAgent({ model: REF })])
  yield* settings.update("provider_recovery", () => ({ [REF]: { failures: 3, next: 0, reason: "HTTP 429" } }))
  yield* settings.set("devices", { [REF]: { concurrency: 1 } })
})

const state = Effect.gen(function* () {
  const catalog = yield* CatalogStore.Service
  const agents = yield* AgentConfigStore.Service
  const settings = yield* SettingsConfigStore.Service
  return {
    models: Object.keys((yield* catalog.providers())[HOST]?.[0]?.models ?? {}),
    pin: AgentConfigStore.fold((yield* agents.agents())["officer"] ?? [])?.model,
    ledger: Object.keys(ProviderRecovery.decode((yield* settings.all())["provider_recovery"])),
    devices: Object.keys(((yield* settings.all())["devices"] ?? {}) as Record<string, unknown>),
  }
})

const run = <A>(effect: Effect.Effect<A, unknown, any>, settings: Layer.Layer<SettingsConfigStore.Service>) =>
  Effect.runPromise(Effect.provide(effect, storesWith(settings)) as Effect.Effect<A>)

describe("provider.remove leaves no dangling reference either", () => {
  test("takes the whole provider, clears a default that named it, and re-pins its officers", async () => {
    const handler = await registeredHandler("provider.remove")
    await run(
      Effect.gen(function* () {
        const catalog = yield* CatalogStore.Service
        const agents = yield* AgentConfigStore.Service
        const settings = yield* SettingsConfigStore.Service
        yield* seed
        yield* catalog.setDefault(`${HOST}/keep`)

        yield* handler({ params: { providerID: HOST } })

        expect((yield* catalog.providers())[HOST]).toBeUndefined()
        expect(yield* catalog.getDefault()).toBeUndefined()
        expect(AgentConfigStore.fold((yield* agents.agents())["officer"] ?? [])?.model).toBeUndefined()
        const all = yield* settings.all()
        expect(Object.keys(ProviderRecovery.decode(all["provider_recovery"]))).toEqual([])
        expect(Object.keys((all["devices"] ?? {}) as Record<string, unknown>)).toEqual([])
      }),
      realSettings,
    )
  })

  test("a default on a DIFFERENT provider survives, and is what the officers move to", async () => {
    const handler = await registeredHandler("provider.remove")
    await run(
      Effect.gen(function* () {
        const catalog = yield* CatalogStore.Service
        const agents = yield* AgentConfigStore.Service
        yield* seed
        yield* catalog.setDefault(REPLACEMENT)

        yield* handler({ params: { providerID: HOST } })

        expect(yield* catalog.getDefault()).toBe(REPLACEMENT)
        expect(AgentConfigStore.fold((yield* agents.agents())["officer"] ?? [])?.model).toBe(REPLACEMENT)
      }),
      realSettings,
    )
  })
})

describe("provider.removeModel leaves no dangling reference", () => {
  test("deleting a model removes it from the catalog, the officer pin, the ledger and the device policy", async () => {
    const handler = await registeredHandler("provider.removeModel")
    await run(
      Effect.gen(function* () {
        yield* seed
        let reloaded = 0
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* ConfigStoreWrite.registerReload("catalog", () =>
              Effect.sync(() => {
                reloaded++
              }),
            )
            yield* handler({ params: { providerID: HOST }, query: { modelID: "drop" } })
          }),
        )

        expect(yield* state).toEqual({ models: ["keep"], pin: REPLACEMENT, ledger: [], devices: [] })
        expect(reloaded).toBe(1)
      }),
      realSettings,
    )
  })

  test("a failure inside the repair rolls the WHOLE delete back, leaving every store naming the model", async () => {
    const handler = await registeredHandler("provider.removeModel")
    const armed = { value: false }
    await run(
      Effect.gen(function* () {
        yield* seed
        const before = yield* state

        armed.value = true
        const exit = yield* handler({ params: { providerID: HOST }, query: { modelID: "drop" } }).pipe(Effect.exit)
        armed.value = false

        expect(exit._tag).toBe("Failure")
        expect(yield* state).toEqual(before)
      }),
      settingsRefusingDevices(armed),
    )
  })

  test("a model that is not in the catalog is refused, and changes nothing", async () => {
    const handler = await registeredHandler("provider.removeModel")
    await run(
      Effect.gen(function* () {
        yield* seed
        const before = yield* state

        const exit = yield* handler({ params: { providerID: HOST }, query: { modelID: "never-existed" } }).pipe(
          Effect.exit,
        )

        expect(exit._tag).toBe("Failure")
        expect(yield* state).toEqual(before)
      }),
      realSettings,
    )
  })

  test("a domain that cannot be re-materialised does not SKIP the other two", async () => {
    const handler = await registeredHandler("provider.removeModel")
    await run(
      Effect.gen(function* () {
        yield* seed
        const reloaded: string[] = []
        const exit = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* ConfigStoreWrite.registerReload("catalog", () => Effect.die(new Error("catalog reload refused")))
            yield* ConfigStoreWrite.registerReload("agents", () =>
              Effect.sync(() => {
                reloaded.push("agents")
              }),
            )
            yield* ConfigStoreWrite.registerReload("devices", () =>
              Effect.sync(() => {
                reloaded.push("devices")
              }),
            )
            return yield* handler({ params: { providerID: HOST }, query: { modelID: "drop" } }).pipe(Effect.exit)
          }),
        )

        expect(exit._tag).toBe("Failure")
        expect(reloaded).toEqual(["agents", "devices"])
        expect(yield* state).toEqual({ models: ["keep"], pin: REPLACEMENT, ledger: [], devices: [] })
      }),
      realSettings,
    )
  })
})
