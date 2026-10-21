import { describe, expect, test } from "bun:test"
import { Effect, Fiber } from "effect"
import { ProviderRecovery } from "@novaclaw/core/session/runner/provider-recovery"
import { RecoveryCadence } from "@novaclaw/core/session/runner/recovery-cadence"

describe("RecoveryCadence.dueRoutes", () => {
  test("selects only routes whose deadline has arrived, and splits the key back out", () => {
    const state: ProviderRecovery.State = {
      "local/due": { failures: 3, next: 1_000 },
      "local/waiting": { failures: 2, next: 9_999 },
    }
    expect(RecoveryCadence.dueRoutes(state, 1_000)).toEqual([
      { providerID: "local", id: "due", failures: 3, next: 1_000 },
    ])
  })

  test("a refused request is never probed: a reachability check cannot observe it", () => {
    const state: ProviderRecovery.State = {
      "local/down": { failures: 3, next: 1_000 },
      "local/refused": { failures: 3, next: 1_000, refusal: true },
    }
    expect(RecoveryCadence.dueRoutes(state, 1_000).map((route) => route.id)).toEqual(["down"])
  })

  test("a malformed key is skipped rather than probed", () => {
    expect(RecoveryCadence.dueRoutes({ nokey: { failures: 2, next: 0 } }, 1_000)).toEqual([])
  })
})

describe("RecoveryCadence.endpointDeferral", () => {
  test("a second model behind a just-probed endpoint waits instead of knocking again", () => {
    expect(RecoveryCadence.endpointDeferral(1_000, 1_000, 5_000)).toBe(6_000)
    expect(RecoveryCadence.endpointDeferral(1_000, 2_000, 5_000)).toBe(6_000)
    expect(RecoveryCadence.endpointDeferral(1_000, 6_000, 5_000)).toBeUndefined()
    expect(RecoveryCadence.endpointDeferral(undefined, 1_000, 5_000)).toBeUndefined()
  })
})

describe("ProviderRecovery retry timing stays inside the invariant and off a rate limiter", () => {
  test("the cadence is the invariant's: 5 s, then doubling, capped at thirty minutes", () => {
    expect(ProviderRecovery.delayMs(1)).toBe(5_000)
    expect(ProviderRecovery.delayMs(2)).toBe(10_000)
    expect(ProviderRecovery.delayMs(3)).toBe(20_000)
    expect(ProviderRecovery.delayMs(20)).toBe(ProviderRecovery.MAX_DELAY_MS)
  })

  test("jitter only ever pushes a retry LATER, and never past the cap", () => {
    for (const failures of [1, 2, 5, 9]) {
      expect(ProviderRecovery.jitteredDelayMs(failures, 0)).toBe(ProviderRecovery.delayMs(failures))
      expect(ProviderRecovery.jitteredDelayMs(failures, 1)).toBeGreaterThan(ProviderRecovery.delayMs(failures))
    }
    for (const failures of [1, 2, 5, 12, 30]) {
      expect(ProviderRecovery.jitteredDelayMs(failures, 1)).toBeLessThanOrEqual(ProviderRecovery.MAX_DELAY_MS)
      expect(ProviderRecovery.jitteredDelayMs(failures, 1)).toBeGreaterThanOrEqual(ProviderRecovery.delayMs(failures))
    }
  })

  test("a 429/503 is floored well beyond the breakage cadence, so a refusal is never retried at 5 s", () => {
    const limited = ProviderRecovery.exhausted({}, { providerID: "zen", id: "m" }, 1_000, "outage", "429", {
      minDelayMs: ProviderRecovery.RATE_LIMIT_MIN_DELAY_MS,
    })
    expect(limited["zen/m"]?.next).toBe(1_000 + ProviderRecovery.RATE_LIMIT_MIN_DELAY_MS)

    const far = ProviderRecovery.exhausted(
      { "zen/m": { failures: 9, next: 0 } },
      { providerID: "zen", id: "m" },
      1_000,
      "outage",
      "429",
      { minDelayMs: ProviderRecovery.RATE_LIMIT_MIN_DELAY_MS },
    )
    expect(far["zen/m"]?.next).toBe(1_000 + ProviderRecovery.delayMs(10))
  })

  test("a refusal is told from a break: only 429 and 503 are rate limits", () => {
    expect(ProviderRecovery.isRateLimit(429)).toBe(true)
    expect(ProviderRecovery.isRateLimit(503)).toBe(true)
    for (const status of [400, 401, 403, 404, 500, 502, 504, undefined]) {
      expect(ProviderRecovery.isRateLimit(status)).toBe(false)
    }
  })

  test("a deferred route keeps its failures and reason, moving only its deadline", () => {
    const state: ProviderRecovery.State = { "zen/m": { failures: 4, next: 10, reason: "HTTP 500" } }
    const moved = ProviderRecovery.deferred(state, { providerID: "zen", id: "m" }, 9_000)
    expect(moved["zen/m"]).toEqual({ failures: 4, next: 9_000, reason: "HTTP 500" })
    expect(ProviderRecovery.deferred(state, { providerID: "zen", id: "m" }, 5)).toEqual(state)
  })
})

describe("RecoveryCadence.runCadence", () => {
  test("probes a due route on the cadence and writes the verdict through the caller", async () => {
    let state: ProviderRecovery.State = { "local/sick": { failures: 2, next: 0 } }
    const probed: string[] = []
    const applied: string[] = []
    const deps: RecoveryCadence.CadenceDeps = {
      read: () => Effect.sync(() => state),
      probe: (route) => {
        probed.push(`${route.providerID}/${route.id}`)
        return Effect.succeed({ kind: "ok" as const })
      },
      apply: (route, outcome, at) => {
        applied.push(outcome.kind)
        state =
          outcome.kind === "ok"
            ? ProviderRecovery.forgotten(state, { providerID: route.providerID, id: route.id })
            : ProviderRecovery.exhausted(state, { providerID: route.providerID, id: route.id }, at, "outage")
        return Effect.void
      },
      now: () => 1_000,
      tickMs: 1,
    }

    const fiber = Effect.runFork(RecoveryCadence.runCadence(deps))
    await new Promise((resolve) => setTimeout(resolve, 20))
    await Effect.runPromise(Fiber.interrupt(fiber))

    expect(probed.length).toBeGreaterThan(0)
    expect(applied).toEqual(["ok"])
    expect(state).toEqual({})
  })

  test("a failing probe extends the backoff and names the reason; a not-yet-due route is never probed", async () => {
    let state: ProviderRecovery.State = {
      "local/sick": { failures: 2, next: 0 },
      "local/waiting": { failures: 2, next: 60_000 },
    }
    const probed: string[] = []
    const deps: RecoveryCadence.CadenceDeps = {
      read: () => Effect.sync(() => state),
      probe: (route) => {
        probed.push(`${route.providerID}/${route.id}`)
        return Effect.succeed({ kind: "failed" as const, reason: "ProviderInternal HTTP 500: nope" })
      },
      apply: (route, outcome, at) => {
        state = ProviderRecovery.exhausted(
          state,
          { providerID: route.providerID, id: route.id },
          at,
          "outage",
          outcome.kind === "failed" ? outcome.reason : undefined,
        )
        return Effect.void
      },
      now: () => 1_000,
      tickMs: 1,
    }

    const fiber = Effect.runFork(RecoveryCadence.runCadence(deps))
    await new Promise((resolve) => setTimeout(resolve, 20))
    await Effect.runPromise(Fiber.interrupt(fiber))

    expect(new Set(probed)).toEqual(new Set(["local/sick"]))
    expect(state["local/sick"]?.failures).toBeGreaterThan(2)
    expect(state["local/sick"]?.reason).toBe("ProviderInternal HTTP 500: nope")
    expect(state["local/waiting"]?.next).toBe(60_000)
  })

  test("a deferred probe is not counted as a failure", async () => {
    let state: ProviderRecovery.State = { "local/busy": { failures: 5, next: 0, reason: "HTTP 503" } }
    const deps: RecoveryCadence.CadenceDeps = {
      read: () => Effect.sync(() => state),
      probe: () => Effect.succeed({ kind: "deferred" as const, until: 2_000 }),
      apply: (route, outcome) => {
        state =
          outcome.kind === "deferred"
            ? ProviderRecovery.deferred(state, { providerID: route.providerID, id: route.id }, outcome.until)
            : state
        return Effect.void
      },
      now: () => 1_000,
      tickMs: 1,
    }

    const fiber = Effect.runFork(RecoveryCadence.runCadence(deps))
    await new Promise((resolve) => setTimeout(resolve, 20))
    await Effect.runPromise(Fiber.interrupt(fiber))

    expect(state["local/busy"]).toEqual({ failures: 5, next: 2_000, reason: "HTTP 503" })
  })
})
