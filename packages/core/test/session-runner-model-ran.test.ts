import { describe, expect } from "bun:test"
import { DateTime, Deferred, Effect, Fiber, Schema } from "effect"
import { Catalog } from "@novaclaw/core/catalog"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { RejectedParameters } from "@novaclaw/llm"
import { ConfigProvider } from "@novaclaw/core/config/provider"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Location } from "@novaclaw/core/location"
import { LocationServiceMap } from "@novaclaw/core/location-services"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionMessage } from "@novaclaw/core/session/message"
import { FileAttachment } from "@novaclaw/core/session/prompt"
import { ModelHealth } from "@novaclaw/core/session/runner/model-health"
import { SessionRunnerModel } from "@novaclaw/core/session/runner/model"
import { ProviderRecovery } from "@novaclaw/core/session/runner/provider-recovery"
import { RecoveryCadence } from "@novaclaw/core/session/runner/recovery-cadence"
import { unreadableTurnAttachments } from "@novaclaw/core/session/runner/to-llm-message"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { ApplicationTools } from "../src/tool/application-tools"
import { Database } from "../src/database/database"
import { EventV2 } from "../src/event"
import { Reference } from "../src/reference"
import { SettingsConfigStore } from "../src/settings-config-store"


const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      ApplicationTools.node,
      CatalogStore.node,
      Database.node,
      EventV2.node,
      SettingsConfigStore.node,
      LocationServiceMap.node,
    ]),
  ),
)

const SEER = ProviderV2.ID.make("seer")
const VISION = ModelV2.ID.make("vision")
const SCRIBE = ProviderV2.ID.make("scribe")
const TEXT = ModelV2.ID.make("text")
const ECHO = ProviderV2.ID.make("echo")
const CLOSE = ModelV2.ID.make("close")

const SICK = { providerID: SEER, id: VISION }

const screenshot = SessionMessage.User.make({
  id: SessionMessage.ID.make("msg_shot"),
  type: "user",
  text: "What is on my screen?",
  files: [
    FileAttachment.make({
      uri: "data:image/png;base64,aGVsbG8=",
      mime: "image/png",
      name: "screenshot.png",
    }),
  ],
  time: { created: DateTime.makeUnsafe(0) },
})

const sessionOn = (location: Location.Ref) =>
  SessionV2.Info.make({
    id: SessionV2.ID.make("ses_model_ran"),
    slug: "test",
    version: "test",
    title: "test",
    model: { id: VISION, providerID: SEER },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
    location,
  })

const defaultSessionOn = (location: Location.Ref) => SessionV2.Info.make({ ...sessionOn(location), model: undefined })

const named = (model: ModelV2.Info | ModelV2.Ref | undefined) =>
  model === undefined ? undefined : `${model.providerID}/${model.id}`

const configuredProvider = (
  url: string,
  modelID: string,
  disabled = false,
  capabilities: { tools: boolean; input: string[]; output: string[] } = {
    tools: true,
    input: ["text", "image"],
    output: ["text"],
  },
) =>
  Schema.decodeUnknownSync(ConfigProvider.Info)({
    api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url, settings: {} },
    models: {
      [modelID]: {
        name: modelID,
        disabled,
        capabilities,
      },
    },
  })

const seedCatalog = (catalog: Catalog.Interface) =>
  catalog.transform((editor) => {
    editor.provider.update(SEER, (provider) => {
      provider.name = "Seer"
      provider.api = {
        type: "aisdk",
        package: "@ai-sdk/openai-compatible",
        url: "http://127.0.0.1:9101/v1",
        settings: {},
      }
      provider.request.body.apiKey = "seer-key"
    })
    editor.model.update(SEER, VISION, (model) => {
      model.name = "Vision"
      model.capabilities = { tools: true, input: ["text", "image"], output: ["text"] }
      model.taxonomy = "smart"
      model.retry = { attempts: 7 }
      model.limit = { context: 4096, output: 512, images: 9 }
    })
    editor.provider.update(SCRIBE, (provider) => {
      provider.name = "Scribe"
      provider.api = {
        type: "aisdk",
        package: "@ai-sdk/openai-compatible",
        url: "http://127.0.0.1:9102/v1",
        settings: {},
      }
      provider.request.body.apiKey = "scribe-key"
    })
    editor.model.update(SCRIBE, TEXT, (model) => {
      model.name = "Text"
      model.capabilities = { tools: true, input: ["text", "image"], output: ["text"] }
      model.taxonomy = "fast"
      model.retry = { attempts: 2 }
      model.limit = { context: 2048, output: 256, images: 3 }
    })
    editor.model.default.set(SCRIBE, TEXT)
  })

describe("SessionRunnerModel — the per-turn facts follow the fallback", () => {
  it.live("a health demotion moves every turn fact, and only a model proven to generate gets its officer back", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = sessionOn(location)

          yield* Effect.gen(function* () {
            yield* Reference.Service
            const catalog = yield* Catalog.Service
            const models = yield* SessionRunnerModel.Service
            const settings = yield* SettingsConfigStore.Service
            yield* seedCatalog(catalog)

            const available = (yield* catalog.model.available()).map(named)
            expect(available).toContain("seer/vision")
            expect(available).toContain("scribe/text")

            const healthy = yield* models.resolveWithDevice(session)
            expect(named(healthy.ran)).toBe("seer/vision")
            const healthyFacts = SessionRunnerModel.perTurnFacts(healthy.ran!)
            expect(healthyFacts.capabilities?.input).toEqual(["text", "image"])
            expect(unreadableTurnAttachments([screenshot], healthyFacts.capabilities)).toEqual([])

            const at = Date.now()
            yield* settings.update("provider_recovery", (current) =>
              ProviderRecovery.failed(ProviderRecovery.decode(current), SICK, at, "outage"),
            )

            const demoted = yield* models.resolveWithDevice(session)
            expect(named(demoted.ran)).toBe("scribe/text")
            expect(named(demoted.substituted?.requested)).toBe("seer/vision")
            expect(demoted.substituted?.requestedName).toBe("Vision")
            expect(demoted.substituted?.reason).toBe("unhealthy")
            expect(named(demoted.substituted?.requested)).toBe("seer/vision")
            expect(demoted.substituted?.requestedName).toBe("Vision")
            expect(demoted.substituted?.reason).toBe("unhealthy")
            expect(named((yield* models.resolveWithDevice(session, { requested: true })).ran)).toBe("scribe/text")
            const facts = SessionRunnerModel.perTurnFacts(demoted.ran!)

            expect(unreadableTurnAttachments([screenshot], facts.capabilities)).toEqual([])

            expect(facts.capabilities?.input).toEqual(["text", "image"])
            expect(facts.ref).toEqual({ providerID: SCRIBE, id: TEXT })
            expect(facts.taxonomy).toBe("fast")
            expect(facts.retryAttempts).toBe(2)
            expect(facts.imageLimit).toBe(3)
            expect(demoted.device.key).toBe("scribe/text")

            expect(yield* models.capabilities(session)).toEqual(facts.capabilities!)
            expect(yield* models.ref(session)).toEqual(facts.ref)
            expect(yield* models.taxonomy(session)).toBe("fast")
            expect(yield* models.retryAttempts(session)).toBe(2)
            expect(yield* models.imageLimit(session)).toBe(3)
            expect((yield* models.device(session))?.key).toBe(demoted.device.key)

            yield* settings.set("provider_recovery", {
              [ProviderRecovery.key(SICK)]: { failures: 1, next: Date.now() - 1 },
            })
            const unproven = yield* models.resolveWithDevice(session)
            expect(named(unproven.ran)).toBe("scribe/text")
            expect(named(unproven.substituted?.requested)).toBe("seer/vision")
            expect(yield* models.assignedRecovered(SICK)).toBe(false)
            yield* settings.update("provider_recovery", (current) =>
              ProviderRecovery.probeAnswered(ProviderRecovery.decode(current), SICK, Date.now()),
            )
            expect(yield* models.assignedRecovered(SICK)).toBe(true)
            const hold = ProviderRecovery.decode((yield* settings.all())["provider_recovery"])[
              ProviderRecovery.key(SICK)
            ]!
            expect(hold.recoveredAt).toBeDefined()
            expect(hold.holdUntil).toBeGreaterThan(Date.now())
            const held = yield* models.resolveWithDevice(session)
            expect(named(held.ran)).toBe("scribe/text")
            expect(named(held.substituted?.requested)).toBe("seer/vision")
            yield* settings.set("provider_recovery", {
              [ProviderRecovery.key(SICK)]: { failures: 1, next: 0, recoveredAt: 1, holdUntil: 2 },
            })
            const back = yield* models.resolveWithDevice(session)
            expect(named(back.ran)).toBe("seer/vision")
            expect(back.substituted).toBeUndefined()
          }).pipe(
            Effect.scoped,
            Effect.provide(LocationServiceMap.Service.get(location)),
            Effect.ensuring(Effect.sync(() => ModelHealth.reset())),
          )
        }),
      ),
    ),
  )

  it.live("the substitute hold keeps only an officer already on its substitute, and No Substitute never leaves", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = sessionOn(location)

          yield* Effect.gen(function* () {
            yield* Reference.Service
            const catalog = yield* Catalog.Service
            const models = yield* SessionRunnerModel.Service
            const settings = yield* SettingsConfigStore.Service
            yield* seedCatalog(catalog)

            const now = Date.now()
            yield* settings.set("provider_recovery", {
              [ProviderRecovery.key(SICK)]: { failures: 1, next: 0, recoveredAt: now, holdUntil: now + 3_600_000 },
            })
            const queued = yield* models.resolveWithDevice(session, { sliceHeld: () => Effect.succeed(false) })
            expect(named(queued.ran)).toBe("seer/vision")
            expect(queued.substituted).toBeUndefined()
            const seated = yield* models.resolveWithDevice(session, { sliceHeld: () => Effect.succeed(true) })
            expect(named(seated.ran)).toBe("scribe/text")
            expect(yield* models.assignedRecovered(SICK)).toBe(true)

            yield* settings.set("provider_recovery", {
              [ProviderRecovery.key(SICK)]: { failures: 2, next: Date.now() + 60_000 },
            })
            expect(yield* models.assignedRecovered(SICK)).toBe(false)

            const refusedAt = Date.now() - 60_000
            yield* settings.set(
              "provider_recovery",
              ProviderRecovery.exhausted({}, SICK, refusedAt, "refusal", "InvalidRequest HTTP 400"),
            )
            yield* settings.update("provider_recovery", (current) =>
              RecoveryCadence.settled(ProviderRecovery.decode(current), SICK, { kind: "ok" }, Date.now(), 0),
            )
            expect(
              yield* models.assignedRecovered(SICK),
              "a reachability probe pulled a queued officer back to a model that refuses its requests",
            ).toBe(false)

            yield* settings.set("provider_recovery", {
              [ProviderRecovery.key(SICK)]: { failures: 2, next: Date.now() + 60_000 },
            })
            const own = yield* models.resolveWithDevice(session, { sliceMs: 600_000 })
            expect(named(own.ran)).toBe("scribe/text")
            const pinned = ProviderRecovery.decode((yield* settings.all())["provider_recovery"])[ProviderRecovery.key(SICK)]!
            expect(pinned.holdUntil! - Date.now()).toBeGreaterThan(590_000)
            expect(pinned.holdUntil! - Date.now()).toBeLessThanOrEqual(600_000)

            yield* settings.set("provider_recovery", {
              [ProviderRecovery.key(SICK)]: { failures: 2, next: Date.now() + 1_500 },
            })
            const started = Date.now()
            const loyal = yield* models.resolveWithDevice(session, { noSubstitute: true })
            expect(named(loyal.ran)).toBe("seer/vision")
            expect(loyal.substituted).toBeUndefined()
            expect(Date.now() - started).toBeGreaterThanOrEqual(1_000)
          }).pipe(
            Effect.scoped,
            Effect.provide(LocationServiceMap.Service.get(location)),
            Effect.ensuring(Effect.sync(() => ModelHealth.reset())),
          )
        }),
      ),
    ),
  )

  it.live("a model with no per-model entry takes the cap of the device that claims its endpoint", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = sessionOn(location)

          yield* Effect.gen(function* () {
            yield* Reference.Service
            const catalog = yield* Catalog.Service
            const models = yield* SessionRunnerModel.Service
            const settings = yield* SettingsConfigStore.Service
            yield* seedCatalog(catalog)

            yield* settings.set("devices", {
              "seer-device": { endpoints: ["http://127.0.0.1:9101"], concurrency: 2, locality: "lan" },
            })
            const resolved = yield* models.resolveWithDevice(session)
            expect(resolved.device.key).toBe("seer/vision")
            expect(resolved.device.concurrency).toBe(2)
            expect(resolved.device.locality).toBe("lan")
          }).pipe(
            Effect.scoped,
            Effect.provide(LocationServiceMap.Service.get(location)),
            Effect.ensuring(Effect.sync(() => ModelHealth.reset())),
          )
        }),
      ),
    ),
  )

  it.live("a per-model entry overrides field-wise over the declared device", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = sessionOn(location)

          yield* Effect.gen(function* () {
            yield* Reference.Service
            const catalog = yield* Catalog.Service
            const models = yield* SessionRunnerModel.Service
            const settings = yield* SettingsConfigStore.Service
            yield* seedCatalog(catalog)

            yield* settings.set("devices", {
              "seer-device": { endpoints: ["http://127.0.0.1:9101"], concurrency: 2, locality: "lan" },
              "seer/vision": { endpoints: [], minRunMs: 5_000 },
            })
            const resolved = yield* models.resolveWithDevice(session)
            expect(resolved.device.key).toBe("seer/vision")
            expect(resolved.device.minRunMs).toBe(5_000)
            expect(resolved.device.concurrency).toBe(2)
            expect(resolved.device.locality).toBe("lan")
          }).pipe(
            Effect.scoped,
            Effect.provide(LocationServiceMap.Service.get(location)),
            Effect.ensuring(Effect.sync(() => ModelHealth.reset())),
          )
        }),
      ),
    ),
  )

  it.live("a sole-user seat waits for its own route until that route is dead, and an ordinary one moves at once", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = sessionOn(location)

          const drive = (taxonomy: "smart" | "special", failures: number) =>
            Effect.gen(function* () {
              yield* Reference.Service
              const catalog = yield* Catalog.Service
              const models = yield* SessionRunnerModel.Service
              const settings = yield* SettingsConfigStore.Service
              yield* seedCatalog(catalog)
              yield* catalog.transform((editor) => editor.model.update(SEER, VISION, (model) => void (model.taxonomy = taxonomy)))

              yield* settings.set("provider_recovery", {
                [ProviderRecovery.key(SICK)]: { failures, next: Date.now() + 30 * 60_000 },
                [ProviderRecovery.key({ providerID: SCRIBE, id: TEXT })]: { failures: 7, next: 0 },
              })

              const waiting = yield* Deferred.make<void>()
              const resolution = yield* models
                .resolveWithDevice(session, {
                  recoveryWait: {
                    started: () => Deferred.succeed(waiting, undefined),
                    ended: () => Effect.void,
                  },
                })
                .pipe(Effect.forkScoped)
              yield* Deferred.await(waiting)
              yield* Effect.sleep("150 millis")
              yield* settings.update("provider_recovery", (current) =>
                ProviderRecovery.forgotten(ProviderRecovery.decode(current), SICK),
              )
              return yield* Fiber.join(resolution).pipe(Effect.timeout("3 seconds"))
            })

          return yield* Effect.gen(function* () {
            const ordinary = yield* drive("smart", 1)
            expect(named(ordinary!.ran)).toBe("scribe/text")
            expect(named(ordinary!.substituted?.requested)).toBe("seer/vision")

            const reserved = yield* drive("special", 1)
            expect(named(reserved!.ran)).toBe("seer/vision")
            expect(reserved!.substituted).toBeUndefined()

            const dead = yield* drive("special", ProviderRecovery.DEAD_AFTER_FAILURES)
            expect(named(dead!.ran)).toBe("scribe/text")
            expect(named(dead!.substituted?.requested)).toBe("seer/vision")
          }).pipe(
            Effect.scoped,
            Effect.provide(LocationServiceMap.Service.get(location)),
            Effect.ensuring(Effect.sync(() => ModelHealth.reset())),
          )
        }),
      ),
    ),
  )

  it.live("a dead sole-user seat takes a healthy substitute in the same turn instead of parking", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = sessionOn(location)

          return yield* Effect.gen(function* () {
            yield* Reference.Service
            const catalog = yield* Catalog.Service
            const models = yield* SessionRunnerModel.Service
            const settings = yield* SettingsConfigStore.Service
            yield* seedCatalog(catalog)
            yield* catalog.transform((editor) => editor.model.update(SEER, VISION, (model) => void (model.taxonomy = "special")))

            yield* settings.set("provider_recovery", {
              [ProviderRecovery.key(SICK)]: {
                failures: 172,
                next: Date.now() + 30 * 60_000,
                reason: "Authentication HTTP 401: api_key_expired",
              },
            })
            const resolved = yield* models.resolveWithDevice(session).pipe(Effect.timeout("2 seconds"))
            expect(named(resolved.ran)).toBe("scribe/text")
            expect(resolved.device.key).toBe("scribe/text")
            expect(named(resolved.substituted?.requested)).toBe("seer/vision")
            expect(resolved.substituted?.reason).toBe("unhealthy")
            const held = ProviderRecovery.decode(yield* settings.get("provider_recovery"))
            expect(ProviderRecovery.substitutedHold(held, SICK, Date.now())).toBe(true)
          }).pipe(
            Effect.scoped,
            Effect.provide(LocationServiceMap.Service.get(location)),
            Effect.ensuring(Effect.sync(() => ModelHealth.reset())),
          )
        }),
      ),
    ),
  )

  it.live("an external successful probe releases a future recovery wait and returns to the assignment", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = sessionOn(location)

          yield* Effect.gen(function* () {
            yield* Reference.Service
            const catalog = yield* Catalog.Service
            const models = yield* SessionRunnerModel.Service
            const settings = yield* SettingsConfigStore.Service
            yield* seedCatalog(catalog)

            const future = Date.now() + 30 * 60_000
            yield* settings.set("provider_recovery", {
              [ProviderRecovery.key(SICK)]: { failures: 7, next: future },
              [ProviderRecovery.key({ providerID: SCRIBE, id: TEXT })]: { failures: 7, next: future },
            })

            const waiting = yield* Deferred.make<void>()
            const resolution = yield* models
              .resolveWithDevice(session, {
                recoveryWait: {
                  started: () => Deferred.succeed(waiting, undefined),
                  ended: () => Effect.void,
                },
              })
              .pipe(Effect.forkScoped)
            yield* Deferred.await(waiting)
            yield* Effect.sleep("100 millis")
            yield* settings.update("provider_recovery", (current) =>
              ProviderRecovery.forgotten(ProviderRecovery.decode(current), SICK),
            )

            const recovered = yield* Fiber.join(resolution).pipe(Effect.timeout("2 seconds"))
            expect(named(recovered.ran)).toBe("seer/vision")
            expect(recovered.substituted).toBeUndefined()
          }).pipe(
            Effect.scoped,
            Effect.provide(LocationServiceMap.Service.get(location)),
            Effect.ensuring(Effect.sync(() => ModelHealth.reset())),
          )
        }),
      ),
    ),
  )
})

describe("SessionRunnerModel — a Settings write committed in another process reaches this catalog", () => {
  it.live("immediately substitutes the enabled default when the former default is switched off", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const store = yield* CatalogStore.Service
          yield* store.setLayers(SEER, [configuredProvider("http://127.0.0.1:9101/v1", String(VISION))])
          yield* store.setLayers(SCRIBE, [configuredProvider("http://127.0.0.1:9102/v1", String(TEXT))])
          yield* store.setDefault(`${SEER}/${VISION}`)

          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = defaultSessionOn(location)
          yield* Effect.gen(function* () {
            yield* Reference.Service
            const catalog = yield* Catalog.Service
            const models = yield* SessionRunnerModel.Service

            expect(named((yield* models.resolveWithDevice(session)).ran)).toBe("seer/vision")

            yield* store.setLayers(SEER, [configuredProvider("http://127.0.0.1:9101/v1", String(VISION), true)])
            yield* store.setDefault(`${SCRIBE}/${TEXT}`)
            expect((yield* catalog.model.get(SEER, VISION))?.enabled).toBe(true)
            yield* ConfigStoreWrite.receive(["catalog"])

            const switched = yield* models.resolveWithDevice(session)
            expect(named(switched.ran)).toBe("scribe/text")
            expect((yield* catalog.model.get(SEER, VISION))?.enabled).toBe(false)
            expect(yield* models.dispatchAllowed({ providerID: SEER, id: VISION })).toBe(false)
            expect(yield* models.dispatchAllowed({ providerID: SCRIBE, id: TEXT })).toBe(true)
            expect(
              yield* models.guardDispatch({ providerID: SCRIBE, id: TEXT }, Effect.succeed("contacted substitute")),
            ).toBe("contacted substitute")
          }).pipe(Effect.scoped, Effect.provide(LocationServiceMap.Service.get(location)))
        }),
      ),
    ),
  )

  it.live("substitutes with the capability-CLOSEST model, not the instance default", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const store = yield* CatalogStore.Service
          yield* store.setLayers(SEER, [
            configuredProvider("http://127.0.0.1:9101/v1", String(VISION), true, {
              tools: true,
              input: ["text"],
              output: ["text"],
            }),
          ])
          yield* store.setLayers(SCRIBE, [
            configuredProvider("http://127.0.0.1:9102/v1", String(TEXT), false, {
              tools: true,
              input: ["text", "image"],
              output: ["text", "image"],
            }),
          ])
          yield* store.setLayers(ECHO, [
            configuredProvider("http://127.0.0.1:9103/v1", String(CLOSE), false, {
              tools: true,
              input: ["text"],
              output: ["text"],
            }),
          ])
          yield* store.setDefault(`${SCRIBE}/${TEXT}`)

          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = sessionOn(location)
          yield* Effect.gen(function* () {
            yield* Reference.Service
            const catalog = yield* Catalog.Service
            const models = yield* SessionRunnerModel.Service
            const available = (yield* catalog.model.available()).map(named)
            expect(available).toContain("scribe/text")
            expect(available).toContain("echo/close")

            const resolved = yield* models.resolveWithDevice(session)
            expect(named(resolved.ran)).toBe("echo/close")
          }).pipe(Effect.scoped, Effect.provide(LocationServiceMap.Service.get(location)))
        }),
      ),
    ),
  )

  it.live("returns to the assigned model the moment the owner switches it back on", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const store = yield* CatalogStore.Service
          yield* store.setLayers(SEER, [configuredProvider("http://127.0.0.1:9101/v1", String(VISION), true)])
          yield* store.setLayers(SCRIBE, [configuredProvider("http://127.0.0.1:9102/v1", String(TEXT))])
          yield* store.setDefault(`${SCRIBE}/${TEXT}`)

          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = sessionOn(location)
          yield* Effect.gen(function* () {
            yield* Reference.Service
            const models = yield* SessionRunnerModel.Service

            const off = yield* models.resolveWithDevice(session)
            expect(named(off.ran)).toBe("scribe/text")
            expect(off.substituted?.reason).toBe("disabled")
            expect(named(off.substituted?.requested)).toBe("seer/vision")
            expect(off.substituted?.requestedName).toBe("vision")
            expect(off.substituted?.requestedName).toBe("vision")

            yield* store.setLayers(SEER, [configuredProvider("http://127.0.0.1:9101/v1", String(VISION), false)])
            yield* ConfigStoreWrite.receive(["catalog"])

            const back = yield* models.resolveWithDevice(session)
            expect(named(back.ran)).toBe("seer/vision")
            expect(back.substituted).toBeUndefined()
          }).pipe(Effect.scoped, Effect.provide(LocationServiceMap.Service.get(location)))
        }),
      ),
    ),
  )

  it.live("refuses dispatch when the switched-off model has no enabled substitute", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const store = yield* CatalogStore.Service
          yield* store.setLayers(SEER, [configuredProvider("http://127.0.0.1:9101/v1", String(VISION))])
          yield* store.setDefault(`${SEER}/${VISION}`)

          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = defaultSessionOn(location)
          yield* Effect.gen(function* () {
            yield* Reference.Service
            const catalog = yield* Catalog.Service
            const models = yield* SessionRunnerModel.Service
            expect(named((yield* models.resolveWithDevice(session)).ran)).toBe("seer/vision")

            yield* store.setLayers(SEER, [configuredProvider("http://127.0.0.1:9101/v1", String(VISION), true)])
            expect((yield* catalog.model.get(SEER, VISION))?.enabled).toBe(true)
            yield* ConfigStoreWrite.receive(["catalog"])
            let contacted = false
            const blocked = yield* Effect.flip(
              models.guardDispatch(
                { providerID: SEER, id: VISION },
                Effect.sync(() => {
                  contacted = true
                }),
              ),
            )
            expect(blocked._tag).toBe("SessionRunnerModel.ModelUnavailableError")
            expect(contacted).toBe(false)

            const error = yield* Effect.flip(models.resolveWithDevice(session))
            expect(error._tag).toBe("SessionRunnerModel.ModelNotSelectedError")
          }).pipe(Effect.scoped, Effect.provide(LocationServiceMap.Service.get(location)))
        }),
      ),
    ),
  )
})

describe("SessionRunnerModel — a replaced endpoint key reaches a running officer", () => {
  it.live("the next resolve carries the new key once the change signal arrives, and never before", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const endpoint = "http://127.0.0.1:9101/v1"
          const store = yield* CatalogStore.Service
          yield* store.setLayers(SEER, [configuredProvider(endpoint, String(VISION))])
          yield* store.setCredentials({ [endpoint]: "expired-key" })

          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = sessionOn(location)
          yield* Effect.gen(function* () {
            yield* Reference.Service
            const models = yield* SessionRunnerModel.Service
            expect((yield* models.resolveWithDevice(session)).ran?.apiKey).toBe("expired-key")

            yield* store.setCredentials({ [endpoint]: "renewed-key" })
            expect((yield* models.resolveWithDevice(session)).ran?.apiKey).toBe("expired-key")

            yield* ConfigStoreWrite.receive(["catalog"])
            expect((yield* models.resolveWithDevice(session)).ran?.apiKey).toBe("renewed-key")
          }).pipe(Effect.scoped, Effect.provide(LocationServiceMap.Service.get(location)))
        }),
      ),
    ),
  )
})

describe("SessionRunnerModel — a parameter a provider refused stays refused", () => {
  it.live("what the client learns is persisted and rides on the model after a restart", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          RejectedParameters.clear()
          const store = yield* CatalogStore.Service
          const settings = yield* SettingsConfigStore.Service
          yield* store.setLayers(SEER, [configuredProvider("http://127.0.0.1:9101/v1", String(VISION))])

          const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
          const session = sessionOn(location)
          yield* Effect.gen(function* () {
            yield* Reference.Service
            const models = yield* SessionRunnerModel.Service
            const first = yield* models.resolveWithDevice(session)
            expect(first.model.compatibility?.rejectedParameters).toBeUndefined()

            RejectedParameters.learn(first.model, ["chat_template_kwargs"])
            let stored: unknown
            for (let tries = 0; tries < 50 && stored === undefined; tries++) {
              yield* Effect.sleep("20 millis")
              stored = ((yield* settings.all())["provider_unsupported_parameters"] as Record<string, unknown> | undefined)?.[
                `${SEER}/${VISION}`
              ]
            }
            expect(stored).toEqual(["chattemplatekwargs"])

            RejectedParameters.clear()
            const restarted = yield* models.resolveWithDevice(session)
            expect(restarted.model.compatibility?.rejectedParameters).toEqual(["chattemplatekwargs"])
          }).pipe(Effect.scoped, Effect.provide(LocationServiceMap.Service.get(location)))
        }),
      ),
    ),
  )
})
