import { describe, expect, test } from "bun:test"
import { EventV2 } from "@novaclaw/core/event"
import { Scope } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Database } from "@novaclaw/core/database/database"
import { EventManifest } from "@novaclaw/schema/event-manifest"
import { Catalog } from "@novaclaw/schema/catalog"
import { ServerEvent } from "@novaclaw/schema/server-event"
import { Effect, Fiber, Stream } from "effect"
import { publicEventStream } from "./event"


const OFFENDER = ServerEvent.Disposed

const CARRIED = Catalog.Event.Updated

const wireTypes = new Set<string>(EventManifest.ServerDefinitions.map((one) => one.type))

const layer = AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node]))

const run = <A>(effect: Effect.Effect<A, unknown, EventV2.Service | Database.Service | Scope.Scope>) =>
  Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(layer)) as Effect.Effect<A>)

describe("the public event stream's manifest asymmetry", () => {
  test("the fixture is real: the offender is PUBLISHABLE and unwireable, the control is wireable", () => {
    const published = new Set<string>(EventManifest.Definitions.map((one) => one.type))
    expect(published.has(OFFENDER.type)).toBe(false)
    expect(wireTypes.has(OFFENDER.type)).toBe(false)
    expect(wireTypes.has(CARRIED.type)).toBe(true)
    expect(published.has(CARRIED.type)).toBe(true)
  })

  test("an event outside the wire union is skipped and the stream keeps delivering", async () => {
    const seen = await run(
      Effect.gen(function* () {
        const events = yield* EventV2.Service
        const stream = yield* publicEventStream(events)
        const collecting = yield* Effect.forkScoped(stream.pipe(Stream.take(3), Stream.runCollect))
        yield* Effect.yieldNow

        yield* events.publish(CARRIED, {})
        yield* events.publish(OFFENDER, { sessionID: "ses_probe" as never, status: { type: "idle" } } as never)
        yield* events.publish(CARRIED, {})

        const frames = yield* Fiber.join(collecting)
        return Array.from(frames).map((frame) => JSON.parse(frame.data as string) as { type: string })
      }),
    )

    expect(seen.map((one) => one.type)).toEqual(["server.connected", CARRIED.type, CARRIED.type])
    expect(seen.some((one) => one.type === OFFENDER.type)).toBe(false)
  }, 20_000)
})
