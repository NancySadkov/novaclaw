import { describe, expect } from "bun:test"
import { Effect, Schema } from "effect"
import { Config } from "@novaclaw/core/config"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Location } from "@novaclaw/core/location"
import { LocationServiceMap } from "@novaclaw/core/location-services"
import { AbsolutePath } from "@novaclaw/core/schema"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { Database } from "../src/database/database"
import { EventV2 } from "../src/event"
import { SettingsConfigStore } from "../src/settings-config-store"
import { ProfileTool } from "../src/tool/profile"
import { ToolRegistry } from "../src/tool/registry"
import { Tool } from "../src/tool/tool"
import { Tools } from "../src/tool/tools"
import { SessionSchema } from "../src/session/schema"
import { executeTool, toolIdentity } from "./lib/tool"


const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, EventV2.node, SettingsConfigStore.node, LocationServiceMap.node]),
  ),
)

const withLocation = <A, E, R>(body: (location: Location.Ref) => Effect.Effect<A, E, R>) =>
  Effect.acquireRelease(
    Effect.promise(() => tmpdir()),
    (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
  ).pipe(Effect.flatMap((dir) => body(Location.Ref.make({ directory: AbsolutePath.make(dir.path) }))))

const horizon = (registry: ToolRegistry.Interface) =>
  registry
    .materialize()
    .pipe(
      Effect.map((materialized) => [
        ...materialized.definitions.map(({ name }) => name),
        ...materialized.deferred.map((source) => source.definition.name),
      ]),
    )

const probeTool = () =>
  Tool.make({
    description: "availability probe",
    input: Schema.Struct({}),
    output: Schema.Struct({}),
    execute: () => Effect.succeed({}),
  })

describe("the profile tool's availability is live, not frozen at location open", () => {
  it.live("the generated registration executes the real implementation and reads later settings writes", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const store = yield* SettingsConfigStore.Service
          yield* store.set("user_profile", { enabled: true, name: "First name" })
          yield* Effect.gen(function* () {
            const registry = yield* ToolRegistry.Service
            const invoke = (id: string) =>
              executeTool(registry, {
                ...toolIdentity,
                sessionID: SessionSchema.ID.make("ses_lazy_profile"),
                call: { type: "tool-call", id, name: "profile", input: {} },
              })
            expect(JSON.stringify(yield* invoke("first"))).toContain("First name")
            yield* store.set("user_profile", { enabled: true, name: "Updated name" })
            expect(JSON.stringify(yield* invoke("second"))).toContain("Updated name")
            yield* store.set("user_profile", { enabled: false, name: "Private name" })
            const withdrawn = yield* invoke("withdrawn")
            expect(withdrawn.type).toBe("error")
            expect(JSON.stringify(withdrawn)).not.toContain("Private name")
          }).pipe(Effect.provide(LocationServiceMap.Service.get(location)))
        }),
      ),
    ),
  )

  it.live("turning sharing ON in Settings reaches the horizon with NO layer rebuild", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const store = yield* SettingsConfigStore.Service
          yield* store.set("user_profile", { enabled: false, name: "Nancy" })
          yield* Effect.gen(function* () {
            const registry = yield* ToolRegistry.Service
            expect(yield* horizon(registry)).not.toContain("profile")

            yield* store.set("user_profile", { enabled: true, name: "Nancy" })

            expect(yield* horizon(registry)).toContain("profile")
          }).pipe(Effect.provide(LocationServiceMap.Service.get(location)))
        }),
      ),
    ),
  )

  it.live("turning sharing OFF withdraws it mid-location — the read is not write-once", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const store = yield* SettingsConfigStore.Service
          yield* store.set("user_profile", { enabled: true, name: "Nancy" })
          yield* Effect.gen(function* () {
            const registry = yield* ToolRegistry.Service
            expect(yield* horizon(registry)).toContain("profile")

            yield* store.set("user_profile", { enabled: false })

            expect(yield* horizon(registry)).not.toContain("profile")
          }).pipe(Effect.provide(LocationServiceMap.Service.get(location)))
        }),
      ),
    ),
  )

  it.live("a tool with no availability predicate is unaffected by the same settings write", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const store = yield* SettingsConfigStore.Service
          yield* Effect.gen(function* () {
            const registry = yield* ToolRegistry.Service

            yield* store.set("user_profile", { enabled: true, name: "Nancy" })
            const before = yield* horizon(registry)
            expect(before).toContain("read")

            yield* store.set("user_profile", { enabled: false })
            const after = yield* horizon(registry)
            expect(after).toContain("read")
            expect(before.filter((entry) => !after.includes(entry))).toEqual(["profile"])
          }).pipe(Effect.provide(LocationServiceMap.Service.get(location)))
        }),
      ),
    ),
  )

  it.live("an EMPTY profile is still advertised — emptiness is the tool's OUTPUT, not its availability", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const store = yield* SettingsConfigStore.Service
          yield* store.remove("user_profile")
          yield* Effect.gen(function* () {
            const registry = yield* ToolRegistry.Service
            expect(yield* horizon(registry)).toContain("profile")
          }).pipe(Effect.provide(LocationServiceMap.Service.get(location)))

          expect(ProfileTool.toModelOutput({})).toBe("The user has not filled in any profile details yet.")
          expect(ProfileTool.toModelOutput({ name: "Nancy" })).toContain("Nancy")
        }),
      ),
    ),
  )
})

describe("ToolRegistry.withAvailability", () => {
  it.live("withdraws and restores a tool as its predicate answers, per materialization", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const tools = yield* Tools.Service
          const registry = yield* ToolRegistry.Service
          let available = true
          yield* tools
            .register({
              availability_probe: ToolRegistry.withAvailability(
                probeTool(),
                Effect.sync(() => available),
              ),
            })
            .pipe(Effect.orDie)

          expect(yield* horizon(registry)).toContain("availability_probe")
          available = false
          expect(yield* horizon(registry)).not.toContain("availability_probe")
          available = true
          expect(yield* horizon(registry)).toContain("availability_probe")
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location))),
      ),
    ),
  )

  it.live("composes with Tool.withPermission when applied LAST, as registry.ts documents", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const tools = yield* Tools.Service
          const registry = yield* ToolRegistry.Service
          yield* tools
            .register({
              availability_after_permission: ToolRegistry.withAvailability(
                Tool.withPermission(probeTool(), "explore"),
                Effect.succeed(false),
              ),
              availability_before_permission: Tool.withPermission(
                ToolRegistry.withAvailability(probeTool(), Effect.succeed(false)),
                "explore",
              ),
            })
            .pipe(Effect.orDie)

          const names = yield* horizon(registry)
          expect(names).not.toContain("availability_after_permission")
          expect(names).toContain("availability_before_permission")
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location))),
      ),
    ),
  )

  it.live("costs a query, not a rebuild — measured", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const config = yield* Config.Service
          const registry = yield* ToolRegistry.Service
          const store = yield* SettingsConfigStore.Service
          yield* store.set("user_profile", { enabled: true, name: "Nancy" })

          const rounds = 50
          for (let index = 0; index < 5; index++) yield* registry.materialize()

          const entriesStart = performance.now()
          for (let index = 0; index < rounds; index++) yield* config.entries()
          const perEntries = (performance.now() - entriesStart) / rounds

          const materializeStart = performance.now()
          for (let index = 0; index < rounds; index++) yield* registry.materialize()
          const perMaterialize = (performance.now() - materializeStart) / rounds

          const offered = (yield* horizon(registry)).length
          console.log(
            `[B7 tier-2a cost] Config.entries() ${perEntries.toFixed(3)} ms/call · ` +
              `ToolRegistry.materialize() ${perMaterialize.toFixed(3)} ms/call over ${offered} tools`,
          )
          expect(perEntries).toBeLessThan(10)
          expect(perMaterialize).toBeLessThan(25)
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location))),
      ),
    ),
  )
})
