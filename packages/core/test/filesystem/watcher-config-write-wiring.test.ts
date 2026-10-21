import { describe, expect } from "bun:test"
import { ConfigProvider, Effect, Layer, Schema } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { Config } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Watcher } from "@novaclaw/core/filesystem/watcher"
import { Location } from "@novaclaw/core/location"
import { LocationServiceMap } from "@novaclaw/core/location-services"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { Database } from "../../src/database/database"
import { EventV2 } from "../../src/event"
import { tmpdir } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"


type FakeSubscription = { readonly directory: string; readonly ignore: string[]; live: boolean }

class FakeHost {
  readonly calls: FakeSubscription[] = []
  readonly binding = {
    watch: (directory: string, options?: { ignoreDirectories?: readonly string[] }) => {
      const call: FakeSubscription = { directory, ignore: [...(options?.ignoreDirectories ?? [])], live: true }
      this.calls.push(call)
      return {
        poll: () => [],
        close: () => {
          call.live = false
        },
      }
    },
  }
}

const flagsLayer = ConfigProvider.layer(
  ConfigProvider.fromUnknown({
    NOVACLAW_EXPERIMENTAL_FILEWATCHER: "true",
    NOVACLAW_EXPERIMENTAL_DISABLE_FILEWATCHER: "false",
  }),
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

describe("a config write reaches the watcher", () => {
  it.live("PATCH-ing watcher.ignore re-subscribes with the new list — no location reopen", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fake = new FakeHost()
        Watcher.setBindingForTest(fake.binding)
        yield* Effect.addFinalizer(() => Effect.sync(() => Watcher.setBindingForTest(undefined)))

        const dir = yield* Effect.acquireRelease(
          Effect.promise(() => tmpdir()),
          (handle) => Effect.promise(() => handle[Symbol.asyncDispose]()),
        )
        const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })

        yield* Effect.gen(function* () {
          yield* Watcher.Service
          yield* Watcher.reload()

          const before = fake.calls.length
          expect(before, "the location's watch should be established").toBeGreaterThan(0)
          expect(fake.calls.at(-1)!.ignore).not.toContain("wired-through-the-write")

          yield* ConfigStoreWrite.apply(decodeInfo({ watcher: { ignore: ["wired-through-the-write"] } }))

          expect(fake.calls.length, "the write must have caused a re-subscribe").toBeGreaterThan(before)
          expect(fake.calls.at(-1)!.ignore).toContain("wired-through-the-write")
          expect(fake.calls.filter((call) => call.live)).toEqual([fake.calls.at(-1)!])
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location)))
      }),
    ),
  )

  it.live("a write that carries no `watcher` key does not churn the subscription", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fake = new FakeHost()
        Watcher.setBindingForTest(fake.binding)
        yield* Effect.addFinalizer(() => Effect.sync(() => Watcher.setBindingForTest(undefined)))

        const dir = yield* Effect.acquireRelease(
          Effect.promise(() => tmpdir()),
          (handle) => Effect.promise(() => handle[Symbol.asyncDispose]()),
        )
        const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })

        yield* Effect.gen(function* () {
          yield* Watcher.Service
          yield* Watcher.reload()
          const before = fake.calls.length

          yield* ConfigStoreWrite.apply(decodeInfo({ snapshots: false }))

          expect(fake.calls.length, "an unrelated config key must not re-subscribe").toBe(before)
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location)))
      }),
    ),
  )
})
