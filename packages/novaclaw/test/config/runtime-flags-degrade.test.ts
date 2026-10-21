import { describe, expect } from "bun:test"
import { ConfigProvider, Effect, Exit, Layer, Logger, References } from "effect"
import { Logging } from "@novaclaw/core/observability/logging"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { it } from "../lib/effect"

const readFlags = RuntimeFlags.Service.useSync((flags) => flags)

describe("RuntimeFlags degrades instead of killing the boot", () => {
  const typo = ConfigProvider.fromUnknown({
    NOVACLAW_ENABLE_EXA: "yess",
    NOVACLAW_ENABLE_PARALLEL: "true",
    NOVACLAW_CLIENT: "desktop",
  })

  const linesOf = (effect: Effect.Effect<unknown>): string[] => {
    const captured: string[] = []
    const capture = Logger.map(Logging.formatter("testrun0"), (line) => {
      captured.push(line)
    })
    Effect.runSync(
      effect.pipe(
        Effect.asVoid,
        Effect.provide(Logger.layer([capture], { mergeWithExisting: false })),
        Effect.provideService(References.MinimumLogLevel, "Info"),
      ),
    )
    return captured
  }

  it.effect("the CONTROL: the raw Config.all layer still dies on that same environment", () =>
    Effect.gen(function* () {
      const raw = RuntimeFlags.Service.defaultLayer.pipe(Layer.provide(ConfigProvider.layer(typo)))
      const exit = yield* Effect.exit(readFlags.pipe(Effect.provide(raw)))

      expect(Exit.isFailure(exit)).toBe(true)
    }),
  )

  it.effect("one malformed variable costs one flag, not the instance", () =>
    Effect.gen(function* () {
      const flags = yield* readFlags.pipe(Effect.provide(RuntimeFlags.defaultLayer), Effect.provide(ConfigProvider.layer(typo)))

      expect(flags.enableExa).toBe(false)
      expect(flags.enableParallel).toBe(true)
      expect(flags.client).toBe("desktop")
    }),
  )

  it.effect("the fault names the variable, mechanically rather than from a hand-kept list", () =>
    Effect.gen(function* () {
      const { faults } = yield* RuntimeFlags.resolve.pipe(Effect.provide(ConfigProvider.layer(typo)))

      expect(faults.map((fault) => fault.field)).toEqual(["enableExa"])
      expect(faults[0]!.variables).toContain("NOVACLAW_ENABLE_EXA")
      expect(faults[0]!.variables).toContain("NOVACLAW_EXPERIMENTAL")
      expect(faults[0]!.cause).toContain("NOVACLAW_ENABLE_EXA")
      expect(faults[0]!.cause).toContain("yess")
    }),
  )

  it.effect("a clean environment reports no faults (negative control)", () =>
    Effect.gen(function* () {
      const clean = ConfigProvider.fromUnknown({ NOVACLAW_ENABLE_EXA: "true" })
      const { flags, faults } = yield* RuntimeFlags.resolve.pipe(Effect.provide(ConfigProvider.layer(clean)))

      expect(faults).toEqual([])
      expect(flags.enableExa).toBe(true)
    }),
  )

  it.effect("the fault is named in the log — ruling 2, on the boot path", () =>
    Effect.gen(function* () {
      const emitted = linesOf(
        Effect.void.pipe(Effect.provide(RuntimeFlags.defaultLayer), Effect.provide(ConfigProvider.layer(typo))),
      )
      const line = emitted.find((entry) => entry.includes("event=instance.flags.parse.failed"))

      expect(line).toBeDefined()
      expect(line).toContain("level=WARN")
      expect(line).toContain("NOVACLAW_ENABLE_EXA")
      expect(line).toContain("instance.cause=")

      expect(
        linesOf(
          Effect.void.pipe(
            Effect.provide(RuntimeFlags.defaultLayer),
            Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
          ),
        ),
      ).toEqual([])
    }),
  )
})
