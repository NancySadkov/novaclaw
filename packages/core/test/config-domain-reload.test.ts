import { describe, expect } from "bun:test"
import { Cause, ConfigProvider, Effect, Exit, Layer, Schema } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandV2 } from "@novaclaw/core/command"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { Config } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Location } from "@novaclaw/core/location"
import { LocationServiceMap } from "@novaclaw/core/location-services"
import { PluginV2 } from "@novaclaw/core/plugin"
import { Reference } from "@novaclaw/core/reference"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { Scratch } from "@novaclaw/core/scratch"
import { Database } from "../src/database/database"
import { EventV2 } from "../src/event"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"


const flagsLayer = ConfigProvider.layer(
  ConfigProvider.fromUnknown({ NOVACLAW_EXPERIMENTAL_DISABLE_FILEWATCHER: "true" }),
)

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SettingsConfigStore.node,
      CatalogStore.node,
      AgentConfigStore.node,
      CommandConfigStore.node,
      ReferenceConfigStore.node,
      LocationServiceMap.node,
    ]),
  ).pipe(Layer.provide(flagsLayer)),
)

const decodeInfo = Schema.decodeUnknownSync(Config.Info)

const PROBE = "wired-through-the-write"

const withLocation = <A, E, R>(body: (location: Location.Ref, directory: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireRelease(
    Effect.promise(() => tmpdir()),
    (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
  ).pipe(Effect.flatMap((dir) => body(Location.Ref.make({ directory: AbsolutePath.make(dir.path) }), dir.path)))

describe("a config write re-materialises the domain it edited", () => {
  it.live("an edited AGENT is live on the same AgentV2 instance — no layer rebuild", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const plugins = yield* PluginV2.Service
          yield* plugins.ready

          const agents = yield* AgentV2.Service
          const id = AgentV2.ID.make(PROBE)
          expect(yield* agents.get(id)).toBeUndefined()

          const dispatchedBefore = ConfigStoreWrite.reloadsDispatched("agents")
          expect(ConfigStoreWrite.registeredReloads("agents")).toBeGreaterThan(0)

          const started = performance.now()
          yield* ConfigStoreWrite.apply(
            decodeInfo({ agents: { [PROBE]: { description: "an agent edited at runtime" } } }),
          )
          const elapsed = performance.now() - started

          expect((yield* agents.get(id))?.description).toBe("an agent edited at runtime")

          yield* ConfigStoreWrite.apply(decodeInfo({ agents: { [PROBE]: { description: "edited again" } } }))
          expect((yield* agents.get(id))?.description).toBe("edited again")

          expect(ConfigStoreWrite.reloadsDispatched("agents") - dispatchedBefore).toBe(2)

          console.log(`[measure] config write + agents re-materialise: ${elapsed.toFixed(1)} ms`)
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location))),
      ),
    ),
  )

  it.live("an edited COMMAND and REFERENCE are live on their same service instances", () =>
    Effect.scoped(
      withLocation((location, directory) =>
        Effect.gen(function* () {
          const plugins = yield* PluginV2.Service
          yield* plugins.ready

          const commands = yield* CommandV2.Service
          const references = yield* Reference.Service

          expect(yield* commands.get(PROBE)).toBeUndefined()
          expect((yield* references.list()).map((entry) => entry.name)).not.toContain(PROBE)

          yield* ConfigStoreWrite.apply(
            decodeInfo({ commands: { [PROBE]: { template: "run the probe", description: "a probe" } } }),
          )
          expect((yield* commands.get(PROBE))?.template).toBe("run the probe")

          yield* ConfigStoreWrite.apply(decodeInfo({ references: { [PROBE]: { path: directory } } }))
          expect((yield* references.list()).map((entry) => String(entry.name))).toContain(PROBE)
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location))),
      ),
    ),
  )
})

describe("the reload guard is per-key, and a failed reload is described honestly", () => {
  it.effect("an unrelated config key re-materialises nothing", () =>
    Effect.gen(function* () {
      const seen: string[] = []
      for (const domain of ConfigStoreWrite.RELOAD_DOMAINS)
        yield* ConfigStoreWrite.registerReload(domain, () =>
          Effect.sync(() => {
            seen.push(domain)
          }),
        )

      yield* ConfigStoreWrite.apply(decodeInfo({ tool_output: { max_lines: 17 } }))
      expect(seen).toEqual([])

      yield* ConfigStoreWrite.apply(decodeInfo({ agents: { [PROBE]: { description: "d" } } }))
      expect(seen).toEqual(["agents"])

      yield* ConfigStoreWrite.apply(decodeInfo({ permissions: [{ action: "read", resource: "*", effect: "allow" }] }))
      expect(seen).toEqual(["agents", "agents"])
    }),
  )

  it.effect("a failed reload keeps the write DURABLE, says so by name, and still refreshes siblings", () =>
    Effect.gen(function* () {
      let sibling = 0
      yield* ConfigStoreWrite.registerReload("agents", () => Effect.die(new Error("materialise exploded")))
      yield* ConfigStoreWrite.registerReload("agents", () =>
        Effect.sync(() => {
          sibling++
        }),
      )

      const exit = yield* ConfigStoreWrite.apply(decodeInfo({ agents: { [PROBE]: { description: "durable" } } })).pipe(
        Effect.exit,
      )

      expect(Exit.isFailure(exit)).toBe(true)
      const message = Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "<the write SUCCEEDED>"
      expect(message).toContain("COMMITTED")
      expect(message).toContain("agents")

      expect(sibling).toBe(1)

      const store = yield* AgentConfigStore.Service
      expect((yield* store.agents())[PROBE]?.at(-1)?.description).toBe("durable")
    }),
  )
})

describe("the agents reload hook derives the scratch grant instead of carrying it", () => {
  const OFFICER = "scratch-door-probe"

  it.live("a stored layer naming ANOTHER officer's scratch is rewritten by the hook, not by the writer", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const plugins = yield* PluginV2.Service
          yield* plugins.ready
          const agents = yield* AgentV2.Service
          const store = yield* AgentConfigStore.Service
          const id = AgentV2.ID.make(OFFICER)
          const own = `${Scratch.forAgent(OFFICER).replaceAll("\\", "/")}/*`
          const foreign = own.replace(`/${OFFICER}/*`, "/some-colleague/*")
          const grant = (resource: string) => [
            { action: "external_directory_read" as const, resource, effect: "allow" as const },
            { action: "external_directory_write" as const, resource, effect: "allow" as const },
          ]

          yield* ConfigStoreWrite.apply(
            decodeInfo({ agents: { [OFFICER]: { description: "first write", permissions: grant(foreign) } } }),
          )

          const held = (yield* store.agents())[OFFICER]?.flatMap((layer) => layer.permissions ?? []) ?? []
          const materialized = (yield* agents.get(id))?.permissions ?? []
          const resources = materialized.map((rule) => String(rule.resource))

          expect(held.map((rule) => String(rule.resource).replaceAll("\\", "/"))).toContain(foreign)
          expect(resources.some((resource) => resource.includes("scratch/some-colleague"))).toBe(false)
          expect(resources.map((resource) => resource.replaceAll("\\", "/"))).toContain(own)

          yield* ConfigStoreWrite.apply(
            decodeInfo({ agents: { [OFFICER]: { description: "second write", permissions: grant(foreign) } } }),
          )
          const again = (yield* agents.get(id))?.permissions.map((rule) => String(rule.resource)) ?? []
          expect(again.some((resource) => resource.includes("scratch/some-colleague"))).toBe(false)
          expect(again.map((resource) => resource.replaceAll("\\", "/"))).toContain(own)
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location))),
      ),
    ),
  )
})
