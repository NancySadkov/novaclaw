import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { Shutdown } from "@novaclaw/core/shutdown"
import { testEffect } from "./lib/effect"

const it = testEffect(Layer.empty)

describe("settling everything inside one deadline", () => {
  it.effect("reports every task settled when they all finish", () =>
    Effect.gen(function* () {
      const report = yield* Shutdown.settleAll(
        [
          { name: "sessions", settle: Effect.void },
          { name: "terminals", settle: Effect.void },
        ],
        "1 second",
      )
      expect(report.settledAll).toBe(true)
      expect(report.forced).toEqual([])
      expect(report.results.map((r) => r.outcome)).toEqual(["settled", "settled"])
    }),
  )

  it.live("names a task that never settles, and still returns", () =>
    Effect.gen(function* () {
      const report = yield* Shutdown.settleAll(
        [
          { name: "sessions", settle: Effect.void },
          { name: "model-worker", settle: Effect.never },
        ],
        "60 millis",
      )
      expect(report.settledAll).toBe(false)
      expect(report.forced).toEqual(["model-worker"])
      expect(report.results.find((r) => r.name === "model-worker")?.outcome).toBe("timed-out")
      expect(report.results.find((r) => r.name === "sessions")?.outcome).toBe("settled")
    }),
  )

  it.effect("a failing task does not cancel its siblings", () =>
    Effect.gen(function* () {
      const report = yield* Shutdown.settleAll(
        [
          { name: "downloads", settle: Effect.fail(new Error("disk went away")) },
          { name: "terminals", settle: Effect.void },
          { name: "sessions", settle: Effect.void },
        ],
        "1 second",
      )
      expect(report.results.find((r) => r.name === "downloads")?.outcome).toBe("failed")
      expect(report.results.find((r) => r.name === "downloads")?.detail).toContain("disk went away")
      expect(
        report.results
          .filter((r) => r.outcome === "settled")
          .map((r) => r.name)
          .toSorted(),
      ).toEqual(["sessions", "terminals"])
      expect(report.forced).toEqual(["downloads"])
    }),
  )

  it.effect("a defect is recorded like a failure rather than escaping", () =>
    Effect.gen(function* () {
      const report = yield* Shutdown.settleAll(
        [{ name: "terminals", settle: Effect.sync(() => JSON.parse("{{ not json") as unknown) }],
        "1 second",
      )
      expect(report.results[0]?.outcome).toBe("failed")
      expect(report.forced).toEqual(["terminals"])
    }),
  )

  it.effect("a task that legitimately returns undefined is not read as a timeout", () =>
    Effect.gen(function* () {
      const report = yield* Shutdown.settleAll([{ name: "sessions", settle: Effect.succeed(undefined) }], "1 second")
      expect(report.results[0]?.outcome).toBe("settled")
    }),
  )

  it.effect("nothing to settle is not a forced shutdown", () =>
    Effect.gen(function* () {
      const report = yield* Shutdown.settleAll([], "1 second")
      expect(report.settledAll).toBe(true)
      expect(report.forced).toEqual([])
    }),
  )

  it.effect("the summary line names what was forced, and says nothing alarming when nothing was", () =>
    Effect.gen(function* () {
      const clean = yield* Shutdown.settleAll([{ name: "sessions", settle: Effect.void }], "1 second")
      expect(Shutdown.describe(clean)).toContain("Everything settled")
      expect(Shutdown.describe(clean)).not.toContain("Forced")
    }),
  )

  it.live("the summary names every forced subsystem", () =>
    Effect.gen(function* () {
      const report = yield* Shutdown.settleAll(
        [
          { name: "model-worker", settle: Effect.never },
          { name: "downloads", settle: Effect.fail(new Error("nope")) },
        ],
        "60 millis",
      )
      const line = Shutdown.describe(report)
      expect(line).toContain("model-worker")
      expect(line).toContain("downloads")
    }),
  )
})
