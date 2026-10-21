import { describe, expect } from "bun:test"
import { Context, Effect, Layer, Schema } from "effect"
import { Config } from "@novaclaw/core/config"
import { ConfigDevice } from "@novaclaw/core/config/device"
import { DeviceRegistry } from "@novaclaw/core/session/device-registry"
import { it } from "./lib/effect"

const configOf = (
  devices: () =>
    | Record<string, { endpoints: string[]; concurrency?: number; locality?: ConfigDevice.Locality; prefillTimeoutMs?: number }>
    | undefined,
) =>
  Layer.succeed(
    Config.Service,
    Config.Service.of({
      entries: () =>
        Effect.sync(() => {
          const value = devices()
          if (value === undefined) return []
          const decoded = Object.fromEntries(
            Object.entries(value).map(([id, entry]) => [id, new ConfigDevice.Info(entry)]),
          )
          return [new Config.Document({ type: "document", info: new Config.Info({ devices: decoded }) })]
        }),
    }),
  )

const registryIn = (config: Layer.Layer<Config.Service>) => DeviceRegistry.layer.pipe(Layer.provide(config))

describe("DeviceRegistry.endpointMap — the grouping algebra", () => {
  it.effect("device capacity is a positive integer and locality is closed-vocabulary", () =>
    Effect.sync(() => {
      const decode = Schema.decodeUnknownSync(ConfigDevice.Info)
      expect(decode({ endpoints: [], concurrency: 3, locality: "local" }).concurrency).toBe(3)
      expect(() => decode({ endpoints: [], concurrency: 0 })).toThrow()
      expect(() => decode({ endpoints: [], concurrency: 1.5 })).toThrow()
      expect(() => decode({ endpoints: [], locality: "nearby" })).toThrow()
    }),
  )

  it.effect("a prefill override inside 10–1800 s decodes, anything outside does not", () =>
    Effect.sync(() => {
      const decode = Schema.decodeUnknownSync(ConfigDevice.Info)
      expect(decode({ endpoints: [], prefillTimeoutMs: 900_000 }).prefillTimeoutMs).toBe(900_000)
      expect(decode({ endpoints: [] }).prefillTimeoutMs).toBeUndefined()
      expect(() => decode({ endpoints: [], prefillTimeoutMs: 9_999 })).toThrow()
      expect(() => decode({ endpoints: [], prefillTimeoutMs: 1_800_001 })).toThrow()
      expect(() => decode({ endpoints: [], prefillTimeoutMs: 900_000.5 })).toThrow()
    }),
  )

  it.effect("collapses several endpoint origins onto ONE device", () =>
    Effect.sync(() => {
      const map = DeviceRegistry.endpointMap({
        spark: { endpoints: ["http://192.168.178.40:8010", "http://192.168.178.40:8011"] },
      })
      expect(map.get("http://192.168.178.40:8010")).toBe("spark")
      expect(map.get("http://192.168.178.40:8011")).toBe("spark")
    }),
  )

  it.effect("normalizes a registered endpoint exactly as a model's url is normalized", () =>
    Effect.sync(() => {
      for (const written of [
        "http://192.168.178.40:8010/v1",
        "http://192.168.178.40:8010/v1/",
        "HTTP://192.168.178.40:8010/V1",
        "http://192.168.178.40:8010",
      ]) {
        const map = DeviceRegistry.endpointMap({ spark: { endpoints: [written] } })
        expect(map.get("http://192.168.178.40:8010")).toBe("spark")
      }
    }),
  )

  it.effect("leaves an unregistered origin unclaimed", () =>
    Effect.sync(() => {
      const map = DeviceRegistry.endpointMap({ spark: { endpoints: ["http://192.168.178.40:8010"] } })
      expect(map.get("http://192.168.178.40:8011")).toBeUndefined()
      expect(map.get("https://api.openai.com")).toBeUndefined()
    }),
  )

  it.effect("ignores an unparsable endpoint instead of failing", () =>
    Effect.sync(() => {
      const map = DeviceRegistry.endpointMap({
        broken: { endpoints: ["not a url", "http://192.168.178.40:8010"] },
      })
      expect(map.size).toBe(1)
      expect(map.get("http://192.168.178.40:8010")).toBe("broken")
    }),
  )

  it.effect("resolves two devices claiming one endpoint deterministically", () =>
    Effect.sync(() => {
      const shared = "http://192.168.178.40:8010"
      const forward = DeviceRegistry.endpointMap({ alpha: { endpoints: [shared] }, beta: { endpoints: [shared] } })
      const reversed = DeviceRegistry.endpointMap({ beta: { endpoints: [shared] }, alpha: { endpoints: [shared] } })
      expect(forward.get(shared)).toBe("alpha")
      expect(reversed.get(shared)).toBe("alpha")
    }),
  )

  it.effect("a model's endpoint resolves to the declared device that claims it", () =>
    Effect.sync(() => {
      const map = DeviceRegistry.endpointMap({
        "spark-device": { endpoints: ["http://192.168.178.40:8010"] },
      })
      expect(DeviceRegistry.declaredDeviceFor(map, "http://192.168.178.40:8010/v1")).toBe("spark-device")
      expect(DeviceRegistry.declaredDeviceFor(map, undefined)).toBeUndefined()
      expect(DeviceRegistry.declaredDeviceFor(map, "not a url")).toBeUndefined()
      expect(DeviceRegistry.declaredDeviceFor(map, "http://192.168.178.41:8010")).toBeUndefined()
    }),
  )

  it.effect("an absent registry is an empty index, not a throw", () =>
    Effect.sync(() => {
      expect(DeviceRegistry.endpointMap(undefined).size).toBe(0)
      expect(DeviceRegistry.endpointMap({}).size).toBe(0)
    }),
  )
})

describe("DeviceRegistry reads through the settings store", () => {
  it.effect("serves a device declared in config", () =>
    Effect.gen(function* () {
      const registry = yield* DeviceRegistry.Service
      expect((yield* registry.endpoints()).get("http://192.168.178.40:8010")).toBe("spark")
    }).pipe(Effect.provide(registryIn(configOf(() => ({ spark: { endpoints: ["http://192.168.178.40:8010/v1"] } }))))),
  )

  it.effect("serves scheduling facts from the same live Device entry", () =>
    Effect.gen(function* () {
      const registry = yield* DeviceRegistry.Service
      expect(yield* registry.profile("spark")).toEqual({
        concurrency: 6,
        locality: "lan",
        prefillTimeoutMs: 900_000,
      })
      expect(yield* registry.profile("missing")).toBeUndefined()
    }).pipe(
      Effect.provide(
        registryIn(
          configOf(() => ({
            spark: {
              endpoints: ["http://192.168.178.40:8010/v1"],
              concurrency: 6,
              locality: "lan",
              prefillTimeoutMs: 900_000,
            },
          })),
        ),
      ),
    ),
  )

  it.effect("picks up a registry edit without a restart", () =>
    Effect.gen(function* () {
      let devices: Record<string, { endpoints: string[] }> = {}
      const registry = yield* Effect.provide(
        Effect.gen(function* () {
          return yield* DeviceRegistry.Service
        }),
        registryIn(configOf(() => devices)),
      )
      expect((yield* registry.endpoints()).get("http://192.168.178.40:8010")).toBeUndefined()
      devices = { spark: { endpoints: ["http://192.168.178.40:8010"] } }
      expect((yield* registry.endpoints()).get("http://192.168.178.40:8010")).toBe("spark")
    }).pipe(Effect.scoped),
  )
})

describe("DeviceRegistry is ONE object per memo map", () => {
  const config = configOf(() => ({ spark: { endpoints: ["http://192.168.178.40:8010"] } }))

  const build = (memoMaps: readonly Layer.MemoMap[]) =>
    Effect.gen(function* () {
      const scope = yield* Effect.scope
      const built: { service: DeviceRegistry.Interface; map: DeviceRegistry.EndpointMap }[] = []
      for (const memoMap of memoMaps) {
        const context = yield* Layer.buildWithMemoMap(registryIn(config), memoMap, scope)
        const service = Context.get(context, DeviceRegistry.Service)
        built.push({ service, map: yield* service.endpoints() })
      }
      return built
    }).pipe(Effect.scoped)

  it.effect("two consumers in ONE memo map resolve to the same object", () =>
    Effect.gen(function* () {
      const memoMap = yield* Layer.makeMemoMap
      const [first, second] = yield* build([memoMap, memoMap])
      expect(first).toBeDefined()
      expect(second).toBeDefined()
      expect(Object.is(first!.service, second!.service)).toBe(true)
    }),
  )

  it.effect("state built through one consumer is served to the other", () =>
    Effect.gen(function* () {
      const memoMap = yield* Layer.makeMemoMap
      const [first, second] = yield* build([memoMap, memoMap])
      expect(Object.is(first!.map, second!.map)).toBe(true)
      expect(second!.map.get("http://192.168.178.40:8010")).toBe("spark")
    }),
  )

  it.effect("separate memo maps must NOT share — the control", () =>
    Effect.gen(function* () {
      const [first, second] = yield* build([yield* Layer.makeMemoMap, yield* Layer.makeMemoMap])
      expect(Object.is(first!.service, second!.service)).toBe(false)
      expect(Object.is(first!.map, second!.map)).toBe(false)
      expect([...second!.map]).toEqual([...first!.map])
    }),
  )
})

describe("DeviceRegistry.prefillTimeoutMsFor — the device override precedence", () => {
  it.effect("a set device override wins over the instance-wide prefill timeout", () =>
    Effect.sync(() => {
      expect(DeviceRegistry.prefillTimeoutMsFor({ prefillTimeoutMs: 900_000 }, 600_000)).toBe(900_000)
    }),
  )

  it.effect("an unset override inherits the instance default", () =>
    Effect.sync(() => {
      expect(DeviceRegistry.prefillTimeoutMsFor({}, 600_000)).toBe(600_000)
      expect(DeviceRegistry.prefillTimeoutMsFor(undefined, 600_000)).toBe(600_000)
    }),
  )

  it.effect("a non-positive stored value is not a policy and inherits too", () =>
    Effect.sync(() => {
      expect(DeviceRegistry.prefillTimeoutMsFor({ prefillTimeoutMs: 0 }, 600_000)).toBe(600_000)
      expect(DeviceRegistry.prefillTimeoutMsFor({ prefillTimeoutMs: -5_000 }, 600_000)).toBe(600_000)
    }),
  )
})

describe("DeviceRegistry.mergeProfiles — per-model override without orphaning the shared cap", () => {
  it.effect("set fields win and unset fields inherit", () =>
    Effect.sync(() => {
      expect(
        DeviceRegistry.mergeProfiles(
          { concurrency: 2, locality: "lan" },
          { minRunMs: 5_000 },
        ),
      ).toEqual({ concurrency: 2, minRunMs: 5_000, prefillTimeoutMs: undefined, locality: "lan" })
    }),
  )

  it.effect("an explicit undefined never clobbers a set base value", () =>
    Effect.sync(() => {
      expect(
        DeviceRegistry.mergeProfiles({ concurrency: 2 }, { concurrency: undefined, minRunMs: 5_000 }),
      ).toEqual({ concurrency: 2, minRunMs: 5_000, prefillTimeoutMs: undefined, locality: undefined })
    }),
  )

  it.effect("either side absent passes the other through", () =>
    Effect.sync(() => {
      const profile = { concurrency: 2 } as const
      expect(DeviceRegistry.mergeProfiles(undefined, profile)).toBe(profile)
      expect(DeviceRegistry.mergeProfiles(profile, undefined)).toBe(profile)
      expect(DeviceRegistry.mergeProfiles(undefined, undefined)).toBeUndefined()
    }),
  )
})
