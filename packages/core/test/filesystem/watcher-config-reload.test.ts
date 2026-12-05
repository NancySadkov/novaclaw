import { afterEach, describe, expect } from "bun:test"
import os from "os"
import path from "path"
import { ConfigProvider, Effect, Layer, Schema } from "effect"
import * as TestConsole from "effect/testing/TestConsole"
import { Config } from "@novaclaw/core/config"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Ignore } from "@novaclaw/core/filesystem/ignore"
import { Watcher } from "@novaclaw/core/filesystem/watcher"
import { Location } from "@novaclaw/core/location"
import { AbsolutePath } from "@novaclaw/core/schema"
import { location } from "../fixture/location"
import { testEffect } from "../lib/effect"


type FakeSubscription = { readonly directory: string; readonly ignore: string[]; live: boolean }

class FakeHost {
  readonly calls: FakeSubscription[] = []
  failNext = false

  get liveCalls() {
    return this.calls.filter((call) => call.live)
  }

  readonly binding = {
    watch: (directory: string, options: { readonly ignoreDirectories: readonly string[] }) => {
      if (this.failNext) {
        this.failNext = false
        throw new Error("host: could not watch")
      }
      const call: FakeSubscription = { directory, ignore: [...options.ignoreDirectories], live: true }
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

function mutableConfig() {
  const state = { ignore: [] as string[] }
  const decode = Schema.decodeUnknownSync(Config.Document)
  const layer = Layer.succeed(
    Config.Service,
    Config.Service.of({
      entries: () => Effect.succeed([decode({ type: "document", info: { watcher: { ignore: state.ignore } } })]),
    }),
  )
  return { state, layer }
}

const flagsLayer = ConfigProvider.layer(
  ConfigProvider.fromUnknown({
    NOVACLAW_EXPERIMENTAL_FILEWATCHER: "true",
    NOVACLAW_EXPERIMENTAL_DISABLE_FILEWATCHER: "false",
  }),
)

const DIRECTORY = path.join(os.tmpdir(), "novaclaw-watcher-config-reload")

function provide(fake: FakeHost, config: Layer.Layer<Config.Service>) {
  const locationLayer = Layer.succeed(
    Location.Service,
    Location.Service.of(location({ directory: AbsolutePath.make(DIRECTORY) })),
  )
  Watcher.setBindingForTest(fake.binding)
  return Effect.provide(
    AppNodeBuilder.build(Watcher.node, [
      [Config.node, config],
      [Location.node, locationLayer],
    ]).pipe(Layer.provide(flagsLayer)),
  )
}

const it = testEffect(AppNodeBuilder.build(LayerNode.group([FSUtil.node, EventV2.node])))

afterEach(() => {
  Watcher.setBindingForTest(undefined)
})

const settled = Watcher.reload

describe("Watcher re-subscribes when watcher.ignore changes", () => {
  it.effect("a live edit to watcher.ignore is in force with no layer rebuild", () => {
    const fake = new FakeHost()
    const config = mutableConfig()
    return Effect.gen(function* () {
      yield* settled()
      expect(fake.calls).toHaveLength(1)
      expect(fake.calls[0]!.directory).toBe(DIRECTORY)
      expect(fake.calls[0]!.ignore).toContain("node_modules")
      expect(fake.calls[0]!.ignore).toContain(".git")
      expect(fake.calls[0]!.ignore).not.toContain("**/*.log")
      expect(fake.calls[0]!.ignore).not.toContain("build-output")

      config.state.ignore = ["build-output"]
      yield* settled()

      expect(fake.calls).toHaveLength(2)
      expect(fake.calls[1]!.ignore).toContain("build-output")
      expect(fake.calls[1]!.ignore).toContain("node_modules")
      expect(fake.liveCalls).toEqual([fake.calls[1]!])
    }).pipe(provide(fake, config.layer))
  })

  it.effect("three config changes leave exactly one live subscription", () => {
    const fake = new FakeHost()
    const config = mutableConfig()
    return Effect.gen(function* () {
      yield* settled()
      expect(fake.calls).toHaveLength(1)
      const created = Watcher.subscriptionsCreated()
      const live = Watcher.liveSubscriptions()

      for (const pattern of ["a", "b", "c"]) {
        config.state.ignore = [pattern]
        yield* settled()
      }

      expect(Watcher.subscriptionsCreated() - created).toBe(3)
      expect(fake.calls).toHaveLength(4)
      expect(Watcher.liveSubscriptions() - live).toBe(0)
      expect(fake.liveCalls).toEqual([fake.calls[3]!])
      expect(fake.calls[3]!.ignore).toContain("c")
    }).pipe(provide(fake, config.layer))
  })

  it.effect("a reload whose ignore list did not change re-subscribes nothing", () => {
    const fake = new FakeHost()
    const config = mutableConfig()
    return Effect.gen(function* () {
      yield* settled()
      expect(fake.calls).toHaveLength(1)

      yield* settled()
      yield* settled()
      expect(fake.calls).toHaveLength(1)
      expect(fake.liveCalls).toHaveLength(1)
    }).pipe(provide(fake, config.layer))
  })

  it.effect("a FAILED re-subscribe keeps the previous subscription, and names what is in force", () => {
    const fake = new FakeHost()
    const config = mutableConfig()
    return Effect.gen(function* () {
      yield* settled()
      const original = fake.calls[0]!

      config.state.ignore = ["never-applied"]
      fake.failNext = true
      yield* settled()

      expect(fake.liveCalls).toEqual([original])
      expect(original.live).toBe(true)
      const logged = (yield* TestConsole.logLines).map((line) => JSON.stringify(line)).join("\n")
      expect(logged).toContain("re-subscribe failed")
      expect(logged).toContain("PREVIOUS ignore list is still in force")

      yield* settled()
      expect(fake.calls).toHaveLength(2)
      expect(fake.calls[1]!.ignore).toContain("never-applied")
      expect(fake.liveCalls).toEqual([fake.calls[1]!])
    }).pipe(provide(fake, config.layer))
  })

  it.effect("teardown releases every subscription, and a later reload cannot resurrect one", () => {
    const fake = new FakeHost()
    const config = mutableConfig()
    return Effect.gen(function* () {
      const live = Watcher.liveSubscriptions()
      const registered = Watcher.registeredWatchers()
      yield* Effect.gen(function* () {
        yield* settled()
        config.state.ignore = ["gone/**"]
        yield* settled()
        expect(fake.liveCalls).toHaveLength(1)
      }).pipe(provide(fake, config.layer))

      expect(fake.liveCalls).toEqual([])
      expect(Watcher.liveSubscriptions()).toBe(live)
      expect(Watcher.registeredWatchers()).toBe(registered)

      yield* settled()
      expect(fake.calls).toHaveLength(2)
      expect(fake.liveCalls).toEqual([])
      expect(Watcher.liveSubscriptions()).toBe(live)
    })
  })
})
