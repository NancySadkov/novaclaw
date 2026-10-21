import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { SettingsConfigStore } from "../../settings-config-store"
import {
  SETTINGS_KEY,
  Service,
  decodeAll,
  firstEventCeilingMs,
  key,
  layer,
  resolveProfile,
  slowFirstEventThresholdMs,
  type Scope,
} from "./model-route-profile-store"

const scope = (overrides: Partial<Scope> = {}): Scope => ({
  providerID: "local",
  wireModelID: "model",
  serverKey: "http://127.0.0.1:8000/v1",
  routeID: "openai-chat",
  protocolID: "openai",
  ...overrides,
})

const memorySettings = (values: Record<string, unknown>) =>
  Layer.succeed(
    SettingsConfigStore.Service,
    SettingsConfigStore.Service.of({
      all: () => Effect.succeed({ ...values }),
      get: (setting) => Effect.succeed(values[setting]),
      set: (setting, value) => Effect.sync(() => void (values[setting] = value)),
      update: (setting, change) => Effect.sync(() => void (values[setting] = change(values[setting]))),
      remove: (setting) => Effect.sync(() => void delete values[setting]),
      serverPassword: () => Effect.succeed(undefined),
      unreadable: () => Effect.succeed([]),
      isEmpty: () => Effect.succeed(Object.keys(values).length === 0),
    }),
  )

const run = <A>(values: Record<string, unknown>, effect: Effect.Effect<A, never, Service>) =>
  Effect.runPromise(effect.pipe(Effect.provide(layer.pipe(Layer.provide(memorySettings(values))))))

describe("model route profile decoding", () => {
  test("salvages valid fields, rejects poisoned values, and retains the newest eight usable ratios", () => {
    const ratios = [1.01, 0, 1.02, Number.NaN, 1.03, 1.04, 1.05, 1.06, 1.07, 1.08, 1.09]
    const decoded = decodeAll({
      valid: {
        promptRatios: ratios,
        promptResidualRatios: [0.99, 1.01],
        imagePatchPixels: 1024,
        prefixCacheRetentionTokens: -1,
        contextWindowTokens: 32_768,
      },
      empty: { promptRatios: [0, Number.POSITIVE_INFINITY], imagePatchPixels: "1024" },
      array: [],
    })

    expect(decoded).toEqual({
      valid: {
        promptRatios: [1.02, 1.03, 1.04, 1.05, 1.06, 1.07, 1.08, 1.09],
        promptResidualRatios: [0.99, 1.01],
        imagePatchPixels: 1024,
      },
    })
  })

  test("the key cannot alias slashes and includes every exact wire-route identity", () => {
    expect(key(scope({ providerID: "a/b", wireModelID: "c" }))).not.toBe(
      key(scope({ providerID: "a", wireModelID: "b/c" })),
    )
    for (const changed of [
      scope({ providerID: "other" }),
      scope({ wireModelID: "other" }),
      scope({ serverKey: "http://other/v1" }),
      scope({ routeID: "responses" }),
      scope({ protocolID: "alternate-chat" }),
    ]) {
      expect(key(changed)).not.toBe(key(scope()))
    }
  })

  test("normalizes equivalent endpoint trailing slashes without merging different endpoints", () => {
    expect(key(scope({ serverKey: "http://host/v1/" }))).toBe(key(scope({ serverKey: "http://host/v1" })))
    expect(key(scope({ serverKey: "http://host/v1///" }))).toBe(key(scope({ serverKey: "http://host/v1" })))
    expect(key(scope({ serverKey: "http://host/v2" }))).not.toBe(key(scope({ serverKey: "http://host/v1" })))
  })
})

describe("model route profile persistence", () => {
  test("ordinary half-window observations cannot poison the shared route with a geometric cap", async () => {
    const route = scope()
    const values: Record<string, unknown> = {
      [SETTINGS_KEY]: {
        [key(route)]: {
          promptRatios: [1],
          promptResidualRatios: [],
          contextWindowTokens: 32_768,
          servedBy: "process-a",
        },
      },
    }

    await run(
      values,
      Effect.gen(function* () {
        const store = yield* Service
        const recovered = yield* store.resolve(route, {})
        expect(recovered).not.toHaveProperty("contextWindowTokens")

        yield* store.observe(route, { estimatedTokens: 126_416, reportedTokens: 126_107 }, "process-a")
        yield* store.observe(route, { estimatedTokens: 64_613, reportedTokens: 63_323 }, "process-a")
      }),
    )

    const persisted = (values[SETTINGS_KEY] as Record<string, Record<string, unknown>>)[key(route)]!
    expect(persisted).not.toHaveProperty("contextWindowTokens")
    expect(persisted.promptRatios).toHaveLength(3)
  })

  test("observations survive through SettingsConfigStore and stay bounded per exact scope", async () => {
    const values: Record<string, unknown> = {}
    const route = scope()
    await run(
      values,
      Effect.gen(function* () {
        const store = yield* Service
        for (let ratio = 1; ratio <= 9; ratio++)
          yield* store.observe(route, { estimatedTokens: 100, reportedTokens: 100 + ratio })
        yield* store.put(route, { imagePatchPixels: 1024, prefixCacheRetentionTokens: 4096 })
      }),
    )

    const persisted = (values[SETTINGS_KEY] as Record<string, unknown>)[key(route)]
    expect(persisted).toEqual({
      promptRatios: [1.02, 1.03, 1.04, 1.05, 1.06, 1.07, 1.08, 1.09],
      promptResidualRatios: [],
      imagePatchPixels: 1024,
      prefixCacheRetentionTokens: 4096,
    })
    await run(
      values,
      Effect.gen(function* () {
        const store = yield* Service
        expect((yield* store.read(route))?.promptRatios).toHaveLength(8)
        expect(yield* store.factor(route)).toBeCloseTo(1.055)
        expect(yield* store.read(scope({ serverKey: "http://other/v1" }))).toBeUndefined()
      }),
    )
  })

  test("invalid observations do not write or displace usable samples", async () => {
    const values: Record<string, unknown> = {}
    await run(
      values,
      Effect.gen(function* () {
        const store = yield* Service
        expect(yield* store.observe(scope(), { estimatedTokens: 0, reportedTokens: 5 })).toBe(false)
        expect(
          yield* store.observe(scope(), { estimatedTokens: Number.MIN_VALUE, reportedTokens: Number.MAX_VALUE }),
        ).toBe(false)
        expect(yield* store.read(scope())).toBeUndefined()
      }),
    )
    expect(values).toEqual({})
  })

  test("serializes concurrent observations so read-modify-write cannot lose the window", async () => {
    const values: Record<string, unknown> = {}
    await run(
      values,
      Effect.gen(function* () {
        const store = yield* Service
        yield* Effect.all(
          Array.from({ length: 20 }, () => store.observe(scope(), { estimatedTokens: 100, reportedTokens: 110 })),
          { concurrency: "unbounded" },
        )
        expect((yield* store.read(scope()))?.promptRatios).toEqual(Array.from({ length: 8 }, () => 1.1))
      }),
    )
  })

  test("persists anchored residual ratios separately from whole-request calibration", async () => {
    const values: Record<string, unknown> = {}
    await run(
      values,
      Effect.gen(function* () {
        const store = yield* Service
        yield* store.observe(scope(), {
          estimatedTokens: 100,
          anchoredEstimatedTokens: 110,
          reportedTokens: 121,
        })
        expect(yield* store.read(scope())).toEqual({
          promptRatios: [1.21],
          promptResidualRatios: [1.1],
        })
        expect(yield* store.resolve(scope(), {})).toMatchObject({
          promptFactor: 1.21,
          promptResidualRatios: [1.1],
        })
      }),
    )
  })

  test("same-URL serving-process changes discard the stale profile before learning again", async () => {
    const values: Record<string, unknown> = {}
    await run(
      values,
      Effect.gen(function* () {
        const store = yield* Service
        yield* store.put(scope(), {
          promptRatios: [1.2, 1.2],
          promptResidualRatios: [0.99, 1.01],
          imagePatchPixels: 1024,
          prefixCacheRetentionTokens: 4096,
          servedBy: "process-a",
        })

        yield* store.observe(
          scope({ serverKey: "http://127.0.0.1:8000/v1/" }),
          { estimatedTokens: 100, reportedTokens: 110 },
          "process-a",
        )
        expect((yield* store.read(scope()))?.promptRatios).toEqual([1.2, 1.2, 1.1])

        yield* store.observe(scope(), { estimatedTokens: 100, reportedTokens: 105 })
        expect((yield* store.read(scope()))?.promptRatios).toEqual([1.2, 1.2, 1.1, 1.05])

        yield* store.observe(scope(), { estimatedTokens: 100, reportedTokens: 115 }, "process-b")
        expect(yield* store.read(scope())).toEqual({
          promptRatios: [1.15],
          promptResidualRatios: [],
          servedBy: "process-b",
        })
      }),
    )
  })

  test("non-prompt discovery also discards predecessor measurements after a same-URL restart", async () => {
    const values: Record<string, unknown> = {}
    await run(
      values,
      Effect.gen(function* () {
        const store = yield* Service
        yield* store.put(scope(), {
          promptRatios: [1.2],
          promptResidualRatios: [1.01],
          imagePatchPixels: 1024,
          prefixCacheRetentionTokens: 4096,
          servedBy: "process-a",
        })

        yield* store.put(scope({ serverKey: "http://127.0.0.1:8000/v1/" }), {
          prefixCacheRetentionTokens: 8192,
          servedBy: "process-b",
        })

        expect(yield* store.read(scope())).toEqual({
          promptRatios: [],
          promptResidualRatios: [],
          prefixCacheRetentionTokens: 8192,
          servedBy: "process-b",
        })
      }),
    )
  })
})

describe("profile precedence", () => {
  test("resolves each property as declared, discovered, persisted, then safe default", () => {
    const persisted = {
      promptRatios: [1.1],
      promptResidualRatios: [0.99, 1.01],
      imagePatchPixels: 900,
      prefixCacheRetentionTokens: 3_000,
      servedBy: "process-a",
    }
    expect(
      resolveProfile(persisted, {
        declared: { imagePatchPixels: 400 },
        discovered: { imagePatchPixels: 500, prefixCacheRetentionTokens: 2_000 },
        safeDefault: { imagePatchPixels: 1024, prefixCacheRetentionTokens: 1_000 },
      }),
    ).toEqual({
      promptFactor: 1.1,
      promptResidualRatios: [0.99, 1.01],
      firstEventMs: [],
      imagePatchPixels: 400,
      prefixCacheRetentionTokens: 2_000,
      servedBy: "process-a",
    })
    expect(resolveProfile(persisted, { safeDefault: { imagePatchPixels: 1024 } }).imagePatchPixels).toBe(900)
    expect(resolveProfile(undefined, { safeDefault: { imagePatchPixels: 1024 } }).imagePatchPixels).toBe(1024)
    expect(
      resolveProfile(persisted, {
        declared: { prefixCacheRetentionTokens: 4_000 },
        discovered: { prefixCacheRetentionTokens: 2_000 },
        safeDefault: { prefixCacheRetentionTokens: 1_000 },
      }).prefixCacheRetentionTokens,
    ).toBe(4_000)
    expect(
      resolveProfile(persisted, {
        discovered: { prefixCacheRetentionTokens: 2_000 },
        safeDefault: { prefixCacheRetentionTokens: 1_000 },
      }).prefixCacheRetentionTokens,
    ).toBe(2_000)
    expect(resolveProfile(persisted, {}).prefixCacheRetentionTokens).toBe(3_000)
    expect(
      resolveProfile(undefined, { safeDefault: { prefixCacheRetentionTokens: 1_000 } }).prefixCacheRetentionTokens,
    ).toBe(1_000)
  })

  test("invalid higher-precedence values cannot mask a usable lower-precedence source", () => {
    expect(
      resolveProfile(
        { promptRatios: [], promptResidualRatios: [], imagePatchPixels: 768 },
        { declared: { imagePatchPixels: Number.NaN }, discovered: { imagePatchPixels: -1 } },
      ).imagePatchPixels,
    ).toBe(768)
    expect(
      resolveProfile(
        { promptRatios: [], promptResidualRatios: [], prefixCacheRetentionTokens: 3_000 },
        {
          declared: { prefixCacheRetentionTokens: 0 },
          discovered: { prefixCacheRetentionTokens: Number.NaN },
        },
      ).prefixCacheRetentionTokens,
    ).toBe(3_000)
  })
})

describe("firstEventCeilingMs", () => {
  test("a measured route closes a dead request in tens of seconds, not minutes", () => {
    expect(firstEventCeilingMs([1_200, 1_500, 2_100, 3_900, 900, 1_500, 2_800, 1_100, 1_400, 3_900], 180_000)).toBe(
      23_400,
    )
  })

  test("an unmeasured route keeps the configured ceiling untouched", () => {
    expect(firstEventCeilingMs([], 180_000)).toBe(180_000)
  })

  test("a route whose honest first event takes minutes raises its own bound", () => {
    expect(firstEventCeilingMs([120_000, 150_000, 90_000], 600_000)).toBe(600_000)
  })

  test("never tighter than 15s, however fast the route has been", () => {
    expect(firstEventCeilingMs([50, 60, 70], 180_000)).toBe(15_000)
  })

  test("🔴 never BELOW what the route is already known to do — the local box it switched off", () => {
    const spark = [13068, 151565, 115360, 151966, 74834, 10656, 13060, 177226]
    const bound = firstEventCeilingMs(spark, 180_000)
    expect(bound).toBe(177226 * 3)
    expect(bound).toBeGreaterThan(177_226)
    expect(firstEventCeilingMs([120_000, 150_000, 90_000], 600_000)).toBe(600_000)
    expect(firstEventCeilingMs([900, 1_100, 1_500], 180_000)).toBe(15_000)
  })

  test("the slow-first-event threshold is derived from the bound and never outruns it", () => {
    expect(slowFirstEventThresholdMs(firstEventCeilingMs([900, 1_100, 1_400, 1_500, 2_800], 180_000))).toBe(15_000)
    expect(slowFirstEventThresholdMs(180_000)).toBe(60_000)
    expect(slowFirstEventThresholdMs(900_000)).toBe(300_000)
    for (const ceiling of [15_000, 20_000, 131_000, 505_000, 900_000])
      expect(slowFirstEventThresholdMs(ceiling)).toBeLessThanOrEqual(ceiling)
  })
})
