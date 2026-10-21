import { describe, expect } from "bun:test"
import { Context, Deferred, Effect, Logger } from "effect"
import { Catalog } from "@novaclaw/schema/catalog"
import { ModelsDev } from "@novaclaw/schema/models-dev"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { PluginV2 } from "@novaclaw/core/plugin"
import { PluginHost } from "@novaclaw/core/plugin/host"
import { PluginPromise } from "@novaclaw/core/plugin/promise"
import { AbsolutePath } from "@novaclaw/core/schema"
import { define } from "@novaclaw/plugin/v2/promise"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

const arrives = (deferred: Deferred.Deferred<void>, what: string) =>
  Deferred.await(deferred).pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => Effect.die(new Error(`timed out waiting for ${what}`)),
    }),
  )

const settle = Effect.gen(function* () {
  for (let index = 0; index < 25; index++) yield* Effect.yieldNow
})

const collectWarnings = () => {
  const warnings: string[] = []
  const collector = Logger.make((options: Logger.Options<unknown>) => {
    if (options.logLevel !== "Warn") return
    warnings.push(Array.isArray(options.message) ? options.message.map(String).join(" ") : String(options.message))
  })
  return { warnings, layer: Logger.layer([collector]) }
}

const recorder = (until: number) =>
  Effect.gen(function* () {
    const seen: string[] = []
    const done = yield* Deferred.make<void>()
    const handler = (event: { readonly id: string }) =>
      Effect.gen(function* () {
        seen.push(event.id)
        if (seen.length >= until) yield* Deferred.succeed(done, undefined)
      })
    return { seen, done, handler }
  })

const explodingRecorder = (until: number) =>
  Effect.gen(function* () {
    const seen: string[] = []
    const done = yield* Deferred.make<void>()
    const handler = (event: { readonly id: string }) =>
      Effect.gen(function* () {
        seen.push(event.id)
        if (seen.length >= until) yield* Deferred.succeed(done, undefined)
        throw new Error("plugin event handler exploded")
      })
    return { seen, done, handler }
  })

describe("PluginHost event domain", () => {
  it.live("delivers an event of the subscribed type", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      const plugin = yield* PluginV2.Service
      const host = yield* PluginHost.make(plugin)
      const target = yield* recorder(1)

      yield* host.event.subscribe("catalog.updated", target.handler)
      const published = yield* events.publish(Catalog.Event.Updated, {})

      yield* arrives(target.done, "the subscribed event")
      expect(target.seen).toEqual([published.id])
    }),
  )

  it.live("does not deliver an event of another type", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      const plugin = yield* PluginV2.Service
      const host = yield* PluginHost.make(plugin)
      const target = yield* recorder(1)

      yield* host.event.subscribe("catalog.updated", target.handler)
      yield* events.publish(ModelsDev.Event.Refreshed, {})
      const wanted = yield* events.publish(Catalog.Event.Updated, {})

      yield* arrives(target.done, "the subscribed event type")
      yield* settle
      expect(target.seen).toEqual([wanted.id])
    }),
  )

  it.live("does not deliver another location's event", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      const plugin = yield* PluginV2.Service
      const location = yield* Location.Service
      const host = yield* PluginHost.make(plugin)
      const target = yield* recorder(1)

      const elsewhere = Location.Ref.make({
        directory: AbsolutePath.make(`${location.directory}-elsewhere`),
      })

      yield* host.event.subscribe("catalog.updated", target.handler)
      const foreign = yield* events.publish(Catalog.Event.Updated, {}, { location: elsewhere })
      const mine = yield* events.publish(Catalog.Event.Updated, {})

      expect(foreign.location?.directory).toBe(elsewhere.directory)
      expect(mine.location?.directory).toBe(location.directory)

      yield* arrives(target.done, "this location's event")
      yield* settle
      expect(target.seen).toEqual([mine.id])
    }),
  )

  it.live("delivers a location-less global event", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      const plugin = yield* PluginV2.Service
      const host = yield* PluginHost.make(plugin)
      const target = yield* recorder(1)

      yield* host.event.subscribe("models-dev.refreshed", target.handler)
      const global = yield* events
        .publish(ModelsDev.Event.Refreshed, {})
        .pipe(
          Effect.updateContext((context: Context.Context<Location.Service>) => Context.omit(Location.Service)(context)),
        )

      expect(global.location).toBeUndefined()

      yield* arrives(target.done, "the location-less global event")
      expect(target.seen).toEqual([global.id])
    }),
  )

  it.live("a throwing handler kills neither its own subscription nor a neighbour's", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      const plugin = yield* PluginV2.Service
      const host = yield* PluginHost.make(plugin)
      const noisy = yield* explodingRecorder(2)
      const quiet = yield* recorder(2)

      yield* host.event.subscribe("catalog.updated", noisy.handler)
      yield* host.event.subscribe("catalog.updated", quiet.handler)

      const first = yield* events.publish(Catalog.Event.Updated, {})
      const second = yield* events.publish(Catalog.Event.Updated, {})

      yield* arrives(noisy.done, "the throwing handler's second delivery")
      yield* arrives(quiet.done, "the neighbouring handler's second delivery")
      expect(noisy.seen).toEqual([first.id, second.id])
      expect(quiet.seen).toEqual([first.id, second.id])
    }),
  )

  it.live("dispose ends the subscription", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      const plugin = yield* PluginV2.Service
      const host = yield* PluginHost.make(plugin)
      const target = yield* recorder(1)
      const barrier = yield* recorder(2)

      const registration = yield* host.event.subscribe("catalog.updated", target.handler)
      yield* host.event.subscribe("catalog.updated", barrier.handler)

      const before = yield* events.publish(Catalog.Event.Updated, {})
      yield* arrives(target.done, "the pre-dispose event")
      expect(target.seen).toEqual([before.id])

      yield* registration.dispose
      const after = yield* events.publish(Catalog.Event.Updated, {})

      yield* arrives(barrier.done, "the post-dispose event on the live sibling")
      yield* settle
      expect(barrier.seen).toEqual([before.id, after.id])
      expect(target.seen).toEqual([before.id])
    }),
  )

  it.live("delivers to a Promise-flavored plugin end to end", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      const plugin = yield* PluginV2.Service
      const host = yield* PluginHost.make(plugin)

      const seen: string[] = []
      let arrive = () => {}
      const arrived = new Promise<void>((resolve) => {
        arrive = resolve
      })

      const promisePlugin = define({
        id: "event-promise",
        setup: async (ctx) => {
          await ctx.event.subscribe("catalog.updated", async (event) => {
            seen.push(event.id)
            arrive()
          })
        },
      })

      yield* PluginPromise.fromPromise(promisePlugin).effect(host)
      const published = yield* events.publish(Catalog.Event.Updated, {})

      yield* Effect.promise(() => arrived).pipe(
        Effect.timeoutOrElse({
          duration: "5 seconds",
          orElse: () => Effect.die(new Error("timed out waiting for the Promise-flavored plugin's delivery")),
        }),
      )
      expect(seen).toEqual([published.id])
    }),
  )

  it.live("warns rather than registering a silently deaf subscription", () =>
    Effect.gen(function* () {
      const plugin = yield* PluginV2.Service
      const host = yield* PluginHost.make(plugin)
      const target = yield* recorder(1)

      const unpublishable = collectWarnings()
      yield* host.event
        .subscribe("server.never.published" as Parameters<typeof host.event.subscribe>[0], target.handler)
        .pipe(Effect.provide(unpublishable.layer))
      expect(unpublishable.warnings.some((line) => line.includes("the kernel never publishes"))).toBe(true)

      const ordinary = collectWarnings()
      yield* host.event.subscribe("catalog.updated", target.handler).pipe(Effect.provide(ordinary.layer))
      expect(ordinary.warnings.some((line) => line.includes("the kernel never publishes"))).toBe(false)
    }),
  )

  it.live("drops — loudly — once a wedged handler falls past the buffer", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      const plugin = yield* PluginV2.Service
      const host = yield* PluginHost.make(plugin)
      const { warnings, layer } = collectWarnings()

      const started = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const wedged = () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined)
          yield* Deferred.await(release)
        })

      yield* host.event.subscribe("catalog.updated", wedged)
      yield* events.publish(Catalog.Event.Updated, {})
      yield* arrives(started, "the wedged handler to take its first event")

      const flood = 300
      yield* Effect.gen(function* () {
        for (let index = 0; index < flood; index++) yield* events.publish(Catalog.Event.Updated, {})
      }).pipe(Effect.provide(layer))

      const dropped = warnings.filter((line) => line.includes("Plugin event dropped"))
      expect(dropped.length).toBeGreaterThan(0)
      expect(dropped.length).toBeLessThan(flood)

      yield* Deferred.succeed(release, undefined)
    }),
  )
})
