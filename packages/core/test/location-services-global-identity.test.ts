import { describe, expect, test } from "bun:test"
import { Context, Effect, Layer, LayerMap } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Node } from "@novaclaw/core/effect/app-node"
import { CapabilityRegistry } from "@novaclaw/core/effect/capability-registry"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { Global } from "@novaclaw/core/global"
import { Location } from "@novaclaw/core/location"
import { LocationServiceMap } from "@novaclaw/core/location-service-map"
import { buildLocationServiceMap, locationServices } from "@novaclaw/core/location-services"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { tmpdir } from "./fixture/tmpdir"


const LOCATIONS = 3

type Probe = { readonly name: string; builds: number; readonly instances: unknown[] }

const probe = (name: string): Probe => ({ name, builds: 0, instances: [] })

const observe = <A, E>(key: Context.Key<A, any>, layer: Layer.Layer<A, E, never>, record: Probe) =>
  Layer.merge(
    Layer.effectDiscard(
      Effect.sync(() => {
        record.builds++
      }),
    ),
    layer.pipe(
      Layer.tap((context) =>
        Effect.sync(() => {
          record.instances.push(Context.get(context as Context.Context<A>, key))
        }),
      ),
    ),
  ) as Layer.Layer<A, E, never>

const observedGlobals = () => {
  const probes = {
    database: probe(Database.Service.key),
    global: probe(Global.Service.key),
    scheduler: probe(SessionScheduler.Service.key),
  }
  const replacements = [
    [Database.node, observe(Database.Service, Database.node.implementation as never, probes.database)],
    [Global.node, observe(Global.Service, Global.node.implementation as never, probes.global)],
    [
      SessionScheduler.node,
      observe(SessionScheduler.Service, SessionScheduler.node.implementation as never, probes.scheduler),
    ],
  ] as unknown as LayerNode.Replacements
  return { probes, replacements }
}

const mirrorLocationServiceMap = (
  replacements: LayerNode.Replacements,
  options: { readonly freshGlobals: boolean },
): Layer.Layer<LocationServiceMap.Service> => {
  const boundReplacements = CapabilityRegistry.bind(locationServices, replacements)
  return Layer.effect(
    LocationServiceMap.Service,
    Effect.map(
      LayerMap.make((ref: Location.Ref) => {
        const all = boundReplacements.concat([[Location.node, Location.boundNode(ref)]])
        const location = LayerNode.hoist(locationServices, Node.tags.values.global, all)
        const globals = LayerNode.compile(location.hoisted)
        return LayerNode.compile(location.node).pipe(
          Layer.fresh,
          Layer.provide(options.freshGlobals ? Layer.fresh(globals) : globals),
        )
      }),
      (map) => ({ ...map }),
    ),
  ) as Layer.Layer<LocationServiceMap.Service>
}

const measure = async (
  mapLayer?: (replacements: LayerNode.Replacements) => Layer.Layer<LocationServiceMap.Service>,
) => {
  const { probes, replacements } = observedGlobals()
  const all = mapLayer
    ? replacements.concat([
        [
          LocationServiceMap.node,
          Node.makeGlobalNode({ service: LocationServiceMap.Service, layer: mapLayer(replacements), deps: [] }),
        ],
      ] as unknown as LayerNode.Replacements)
    : replacements
  const app = AppNodeBuilder.build(
    LayerNode.group([Database.node, EventV2.node, SettingsConfigStore.node, LocationServiceMap.node]),
    all,
  ) as Layer.Layer<never, unknown, never>

  const dirs = await Promise.all(Array.from({ length: LOCATIONS }, () => tmpdir()))
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const map = yield* LocationServiceMap.Service
        for (const dir of dirs) {
          yield* map.contextEffect(Location.Ref.make({ directory: AbsolutePath.make(dir.path) }))
        }
      }).pipe(Effect.scoped, Effect.provide(app)) as Effect.Effect<void, unknown, never>,
    )
  } finally {
    await Promise.all(dirs.map((dir) => dir[Symbol.asyncDispose]()))
  }
  return Object.values(probes)
}

const violations = (probes: readonly Probe[]) =>
  probes.flatMap((item) => {
    const instances = new Set(item.instances).size
    return item.builds === 1 && instances === 1
      ? []
      : [
          `${item.name}: expected exactly 1 build and 1 instance per process, got ${item.builds} builds ` +
            `and ${instances} distinct instances across ${LOCATIONS} locations`,
        ]
  })

describe("location services global identity", () => {
  test("one folder spelling builds one location graph", async () => {
    const dir = await tmpdir()
    try {
      const app = AppNodeBuilder.build(
        LayerNode.group([Database.node, EventV2.node, SettingsConfigStore.node, LocationServiceMap.node]),
      ) as Layer.Layer<never, unknown, never>
      const locations = await Effect.runPromise(
        Effect.gen(function* () {
          const map = yield* LocationServiceMap.Service
          const first = yield* map.contextEffect(Location.Ref.make({ directory: AbsolutePath.make(dir.path) }))
          const alternate = process.platform === "win32" ? dir.path.replaceAll("\\", "/") : `${dir.path}/.`
          const second = yield* map.contextEffect(Location.Ref.make({ directory: AbsolutePath.make(alternate) }))
          return [Context.get(first, Location.Service), Context.get(second, Location.Service)]
        }).pipe(Effect.scoped, Effect.provide(app)) as Effect.Effect<[Location.Interface, Location.Interface], unknown, never>,
      )
      expect(locations[0]).toBe(locations[1])
    } finally {
      await dir[Symbol.asyncDispose]()
    }
  }, 20000)

  test("hoists every direct one-per-process service into the global half", () => {
    const { hoisted } = LayerNode.hoist(locationServices, Node.tags.values.global, [])
    const names = hoisted.dependencies.map((item) => item.name)
    for (const key of [
      Database.Service.key,
      Global.Service.key,
      SessionScheduler.Service.key,
    ]) {
      expect(names).toContain(key)
    }
  })

  test("builds database, global and scheduler exactly once across three locations", async () => {
    expect(violations(await measure())).toEqual([])
  }, 20000)

  test("measures the same when the production wiring is mirrored locally", async () => {
    expect(
      violations(await measure((replacements) => mirrorLocationServiceMap(replacements, { freshGlobals: false }))),
    ).toEqual([])
  }, 20000)

  test("goes red with the exact per-service message when the global half is built unshared", async () => {
    const measured = await measure((replacements) => mirrorLocationServiceMap(replacements, { freshGlobals: true }))
    expect(violations(measured)).toEqual([
      "@novaclaw/v2/storage/Database: expected exactly 1 build and 1 instance per process, got 4 builds and 4 distinct instances across 3 locations",
      "@novaclaw/Global: expected exactly 1 build and 1 instance per process, got 3 builds and 3 distinct instances across 3 locations",
      "@novaclaw/v2/SessionScheduler: expected exactly 1 build and 1 instance per process, got 3 builds and 3 distinct instances across 3 locations",
    ])
  }, 20000)
})
