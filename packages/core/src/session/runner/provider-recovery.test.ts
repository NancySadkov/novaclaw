import { describe, expect, test } from "bun:test"
import {
  AuthenticationReason,
  ContentPolicyReason,
  InvalidRequestReason,
  ProviderInternalReason,
  QuotaExceededReason,
  RateLimitReason,
  TransportReason,
} from "@novaclaw/llm"
import { ProviderRecovery } from "./provider-recovery"
import { RecoveryCadence } from "./recovery-cadence"

const primary = { providerID: "spark", id: "qwen" }

describe("durable provider recovery", () => {
  test("backs off forever from five seconds to thirty minutes and resets on success", () => {
    let state: ProviderRecovery.State = {}
    let at = 1_000
    for (let failures = 1; failures <= 12; failures++) {
      state = ProviderRecovery.failed(state, primary, at, "outage")
      expect(state[ProviderRecovery.key(primary)]?.failures).toBe(failures)
      expect(state[ProviderRecovery.key(primary)]?.next).toBe(at + ProviderRecovery.delayMs(failures))
      at += ProviderRecovery.delayMs(failures)
    }
    expect(ProviderRecovery.delayMs(1)).toBe(5_000)
    expect(ProviderRecovery.delayMs(2)).toBe(10_000)
    expect(ProviderRecovery.delayMs(99)).toBe(30 * 60_000)
    expect(ProviderRecovery.forgotten(state, primary)).toEqual({})
    expect(ProviderRecovery.failed({}, primary, at, "outage")[ProviderRecovery.key(primary)]?.next).toBe(at + 5_000)
  })

  test("routes during backoff and permits a reconnect probe when the deadline arrives", () => {
    const state = ProviderRecovery.failed({}, primary, 10_000, "outage")
    expect(ProviderRecovery.unavailable(state, primary, 14_999)).toBe(true)
    expect(ProviderRecovery.unavailable(state, primary, 15_000)).toBe(false)
  })

  test("a throttling answer waits a minute at least, so a rate limit cannot become a ban", () => {
    const at = 1_000_000
    const throttled = ProviderRecovery.exhausted(
      {},
      primary,
      at,
      "outage",
      "429",
      ProviderRecovery.retryOptions(new RateLimitReason({ message: "429" }), 0),
    )
    expect(throttled[ProviderRecovery.key(primary)]!.next - at).toBeGreaterThanOrEqual(
      ProviderRecovery.RATE_LIMIT_MIN_DELAY_MS,
    )

    const ordinary = ProviderRecovery.exhausted(
      {},
      primary,
      at,
      "outage",
      "500",
      ProviderRecovery.retryOptions(new ProviderInternalReason({ message: "500", status: 500 }), 0),
    )
    expect(ordinary[ProviderRecovery.key(primary)]!.next - at).toBe(ProviderRecovery.delayMs(2))

    const spread = ProviderRecovery.exhausted(
      {},
      primary,
      at,
      "outage",
      "500",
      ProviderRecovery.retryOptions(new ProviderInternalReason({ message: "500", status: 500 }), 1),
    )
    expect(spread[ProviderRecovery.key(primary)]!.next - at).toBeGreaterThan(ProviderRecovery.delayMs(2))
  })

  test("substituting holds the sick model for the substitute's own slice", () => {
    const at = 1_000_000
    let state: ProviderRecovery.State = {}
    for (let failures = 1; failures <= 12; failures++)
      state = ProviderRecovery.failed(state, primary, at - failures, "outage")
    expect(ProviderRecovery.substitutedHold(state, primary, at)).toBe(false)

    const slice = 3_600_000
    const held = ProviderRecovery.heldOnSubstitution(state, primary, at, slice)
    expect(held[ProviderRecovery.key(primary)]!.holdUntil! - at).toBe(slice)
    expect(ProviderRecovery.substitutedHold(held, primary, at)).toBe(true)
    expect(ProviderRecovery.substitutedHold(held, primary, at + slice)).toBe(false)

    const blip = ProviderRecovery.heldOnSubstitution(
      ProviderRecovery.failed({}, primary, at, "outage"),
      primary,
      at,
      slice,
    )
    expect(blip[ProviderRecovery.key(primary)]!.holdUntil! - at).toBe(slice)

    const shortSlice = ProviderRecovery.heldOnSubstitution(state, primary, at, 600_000)
    expect(shortSlice[ProviderRecovery.key(primary)]!.holdUntil! - at).toBe(600_000)
  })

  test("counts the one quick reconnect before switching to single recovery probes", () => {
    const exhausted = ProviderRecovery.exhausted({}, primary, 10_000, "outage")
    expect(exhausted[ProviderRecovery.key(primary)]).toEqual({ failures: 2, next: 20_000 })
    expect(ProviderRecovery.exhausted(exhausted, primary, 20_000, "outage")[ProviderRecovery.key(primary)]).toEqual({
      failures: 3,
      next: 40_000,
    })
  })

  test("a substitute must cover tools and every input/output modality", () => {
    const required = { tools: true, input: ["text", "image"], output: ["text"] }
    expect(
      ProviderRecovery.capabilitiesMatch(required, {
        tools: true,
        input: ["text", "image", "audio"],
        output: ["text"],
      }),
    ).toBe(true)
    expect(
      ProviderRecovery.capabilitiesMatch(required, { tools: false, input: ["text", "image"], output: ["text"] }),
    ).toBe(false)
    expect(ProviderRecovery.capabilitiesMatch(required, { tools: true, input: ["text"], output: ["text"] })).toBe(false)
  })

  test("an empty capability profile is unknown, while a declared limitation still vetoes substitution", () => {
    const required = { tools: true, input: ["text", "image"], output: ["text"] }
    expect(ProviderRecovery.capabilitiesMatch(required, undefined)).toBe(true)
    expect(ProviderRecovery.capabilitiesMatch(required, { tools: false, input: [], output: [] })).toBe(true)
    expect(ProviderRecovery.capabilitiesMatch(required, { tools: false, input: ["text"], output: ["text"] })).toBe(
      false,
    )
    expect(ProviderRecovery.capabilitiesMatch(required, { tools: true, input: ["text"], output: ["text"] })).toBe(false)
  })

  test("closeness is a DISTANCE, not a preference for the biggest survivor", () => {
    const required = { tools: true, input: ["text"], output: ["text"] }
    const exact = { tools: true, input: ["text"], output: ["text"] }
    const modest = { tools: true, input: ["text", "image"], output: ["text"] }
    const lavish = { tools: true, input: ["text", "image", "audio"], output: ["text", "image"] }
    expect(ProviderRecovery.capabilityDistance(required, exact)).toBe(0)
    expect(ProviderRecovery.capabilityDistance(required, modest)).toBe(1)
    expect(ProviderRecovery.capabilityDistance(required, lavish)).toBe(3)
    expect(ProviderRecovery.capabilityDistance(required, modest)).toBeLessThan(
      ProviderRecovery.capabilityDistance(required, lavish),
    )
    expect(
      ProviderRecovery.capabilityDistance({ tools: true, input: ["text", "image"], output: ["text"] }, exact),
    ).toBe(1)
  })

  test("no declared capabilities on either side is NO EVIDENCE, not maximal distance", () => {
    expect(ProviderRecovery.capabilityDistance(undefined, { tools: true, input: ["text"], output: ["text"] })).toBe(0)
    expect(ProviderRecovery.capabilityDistance({ tools: true, input: ["text"], output: ["text"] }, undefined)).toBe(0)
    expect(
      ProviderRecovery.capabilityDistance(
        { tools: true, input: ["text"], output: ["text"] },
        { tools: false, input: [], output: [] },
      ),
    ).toBe(0)
  })

  test("🔴 the last failure's diagnostic is kept, bounded, and survives a decode", () => {
    const state = ProviderRecovery.exhausted(
      {},
      primary,
      10_000,
      "outage",
      "Transport HTTP 500: Upstream failed\nline two",
    )
    expect(ProviderRecovery.reason(state, primary)).toBe("Transport HTTP 500: Upstream failed line two")
    expect(ProviderRecovery.reason(ProviderRecovery.decode(state), primary)).toBe(
      "Transport HTTP 500: Upstream failed line two",
    )
    const kept = ProviderRecovery.reason(
      ProviderRecovery.failed({}, primary, 10_000, "outage", "x".repeat(400)),
      primary,
    )!
    expect(kept.length).toBe(ProviderRecovery.MAX_REASON_CHARS)
    expect(kept.endsWith("…")).toBe(true)
    expect(ProviderRecovery.reason(ProviderRecovery.failed(state, primary, 20_000, "outage"), primary)).toBeUndefined()
    expect(ProviderRecovery.reason({}, primary)).toBeUndefined()
  })

  test("chooses the earliest recovery probe when every compatible route is down", () => {
    const first = { providerID: "local", id: "first" }
    const second = { providerID: "local", id: "second" }
    const state = {
      "local/first": { failures: 3, next: 8_000 },
      "local/second": { failures: 2, next: 4_000 },
    }
    expect(ProviderRecovery.earliest(state, [first, second])).toEqual({ model: second, next: 4_000 })
    expect(ProviderRecovery.earliest({}, [first])).toBeUndefined()
  })
})

describe("substitute stickiness — rotation at most once per hold", () => {
  const outage = (failures: number, at = 10_000): ProviderRecovery.State => {
    let state: ProviderRecovery.State = {}
    for (let i = 0; i < failures; i++) {
      state = ProviderRecovery.failed(state, primary, at, "outage")
      at += ProviderRecovery.delayMs(i + 1)
    }
    return state
  }

  test("a first success after an outage holds traffic off, scaled by the outage's depth", () => {
    const blip = ProviderRecovery.served(outage(1), primary, 100_000)
    expect(ProviderRecovery.substitutedHold(blip, primary, 109_999)).toBe(true)
    expect(ProviderRecovery.substitutedHold(blip, primary, 110_000)).toBe(false)
    const short = ProviderRecovery.served(outage(3), primary, 100_000)
    expect(ProviderRecovery.substitutedHold(short, primary, 139_999)).toBe(true)
    expect(ProviderRecovery.substitutedHold(short, primary, 140_000)).toBe(false)
    const deep = ProviderRecovery.served(outage(12), primary, 100_000)
    const entry = deep[ProviderRecovery.key(primary)]!
    expect(entry.holdUntil).toBe(100_000 + ProviderRecovery.SUBSTITUTE_HOLD_MAX_MS)
    expect(ProviderRecovery.substitutedHold(deep, primary, 100_000 + 3_600_000 - 1)).toBe(true)
    expect(ProviderRecovery.substitutedHold(deep, primary, 100_000 + 3_600_000)).toBe(false)
  })

  test("no row, no hold — and a lapsed hold holds nothing", () => {
    expect(ProviderRecovery.substitutedHold({}, primary, 10_000)).toBe(false)
    const lapsed = ProviderRecovery.served(outage(2), primary, 10_000)
    expect(ProviderRecovery.substitutedHold(lapsed, primary, 10_000 + 3_600_000)).toBe(false)
  })

  test("only an unrecorded or probe-cleared route may receive a turn", () => {
    expect(ProviderRecovery.provenAlive({}, primary)).toBe(true)
    const failed = ProviderRecovery.failed({}, primary, 10_000, "outage")
    expect(ProviderRecovery.provenAlive(failed, primary)).toBe(false)
    const exhausted = ProviderRecovery.exhausted({}, primary, 10_000, "outage")
    expect(ProviderRecovery.provenAlive(exhausted, primary)).toBe(false)
    const proved = ProviderRecovery.probeAnswered(exhausted, primary, 20_000)
    expect(ProviderRecovery.provenAlive(proved, primary)).toBe(true)
  })

  test("🔴 an outage stays awaiting proof after its backoff lapses, until a probe or a turn generates", () => {
    expect(ProviderRecovery.awaitingProof({}, primary)).toBe(false)
    const outage = ProviderRecovery.failed({}, primary, 10_000, "outage")
    expect(ProviderRecovery.unavailable(outage, primary, 10_000 + 3_600_000)).toBe(false)
    expect(ProviderRecovery.awaitingProof(outage, primary)).toBe(true)
    expect(ProviderRecovery.awaitingProof(ProviderRecovery.probeAnswered(outage, primary, 20_000), primary)).toBe(false)
    expect(ProviderRecovery.awaitingProof(ProviderRecovery.served(outage, primary, 20_000), primary)).toBe(false)
  })

  test("a refusal never waits for a proof the probe cannot give", () => {
    const refusal = ProviderRecovery.failed({}, primary, 10_000, "refusal")
    expect(ProviderRecovery.probeAnswered(refusal, primary, 20_000)).toBe(refusal)
    expect(ProviderRecovery.awaitingProof(refusal, primary)).toBe(false)
  })

  test("a success while already recovered deletes the row: durable health ends the episode", () => {
    const held = ProviderRecovery.served(outage(3), primary, 10_000)
    expect(ProviderRecovery.served(held, primary, 20_000)).toBe(held)
    expect(ProviderRecovery.served(held, primary, 10_000 + 3_600_000)).toEqual({})
  })

  test("a failure during a hold opens a fresh outage and drops the stale hold", () => {
    const held = ProviderRecovery.served(outage(3), primary, 10_000)
    const fresh = ProviderRecovery.failed(held, primary, 20_000, "outage", "down again")
    const entry = fresh[ProviderRecovery.key(primary)]!
    expect(entry.failures).toBe(1)
    expect(entry.next).toBe(25_000)
    expect(entry.recoveredAt).toBeUndefined()
    expect(entry.holdUntil).toBeUndefined()
    expect(ProviderRecovery.substitutedHold(fresh, primary, 20_000)).toBe(false)
  })

  test("the hold survives a settings-store round trip", () => {
    const held = ProviderRecovery.served(outage(2), primary, 10_000)
    const roundTripped = ProviderRecovery.decode(JSON.parse(JSON.stringify(held)))
    expect(ProviderRecovery.substitutedHold(roundTripped, primary, 15_000)).toBe(true)
    expect(roundTripped[ProviderRecovery.key(primary)]?.recoveredAt).toBe(10_000)
  })

  test("garbage hold stamps never widen a row into a hold", () => {
    const dirty = {
      [ProviderRecovery.key(primary)]: { failures: 2, next: 5_000, recoveredAt: "soon", holdUntil: -3 },
    }
    const decoded = ProviderRecovery.decode(dirty)
    expect(ProviderRecovery.substitutedHold(decoded, primary, 10_000)).toBe(false)
    expect(decoded[ProviderRecovery.key(primary)]).toEqual({ failures: 2, next: 5_000 })
  })

  test("the background cadence does not probe a held route", () => {
    const held = ProviderRecovery.served(outage(3), primary, 10_000)
    expect(RecoveryCadence.dueRoutes(held, 46_000)).toEqual([])
    expect(RecoveryCadence.dueRoutes(held, 50_000).map((route) => route.id)).toEqual(["qwen"])
  })

  test("a route held because traffic moved OFF it is still probed: only a proof of life can end its outage", () => {
    const at = 1_000_000
    const slice = 3_600_000
    const stalled = ProviderRecovery.exhausted({}, primary, at, "outage", "Transport: did not finish its reply")
    const held = ProviderRecovery.heldOnSubstitution(stalled, primary, at, slice)
    const due = stalled[ProviderRecovery.key(primary)]!.next
    expect(ProviderRecovery.dead(held, primary)).toBe(true)
    expect(RecoveryCadence.dueRoutes(held, due - 1)).toEqual([])
    expect(RecoveryCadence.dueRoutes(held, due).map((route) => route.id)).toEqual(["qwen"])
    const proved = ProviderRecovery.probeAnswered(held, primary, due)
    expect(ProviderRecovery.dead(proved, primary)).toBe(false)
    expect(ProviderRecovery.seatReserved(proved, { ...primary, taxonomy: "special" })).toBe(true)
    expect(proved[ProviderRecovery.key(primary)]!.holdUntil).toBe(at + slice)
    expect(RecoveryCadence.dueRoutes(proved, due + 1)).toEqual([])
  })
})

describe("a refusal of the request is not an outage a probe can clear", () => {
  const refused = "InvalidRequest HTTP 400: reasoning_effort is not supported"

  test("only a provider rejecting the request itself is a refusal", () => {
    expect(ProviderRecovery.faultOf(new InvalidRequestReason({ message: "400" }))).toBe("refusal")
    expect(ProviderRecovery.faultOf(new ContentPolicyReason({ message: "400" }))).toBe("refusal")
    for (const reason of [
      new TransportReason({ message: "reset" }),
      new ProviderInternalReason({ message: "502", status: 502 }),
      new RateLimitReason({ message: "429" }),
      new QuotaExceededReason({ message: "quota" }),
      new AuthenticationReason({ message: "401", kind: "invalid" }),
      undefined,
    ]) {
      expect(ProviderRecovery.faultOf(reason)).toBe("outage")
    }
  })

  test("the real throttling tags floor the retry; any other tag does not", () => {
    for (const reason of [new RateLimitReason({ message: "429" }), new QuotaExceededReason({ message: "quota" })]) {
      expect(ProviderRecovery.retryOptions(reason, 0).minDelayMs).toBe(ProviderRecovery.RATE_LIMIT_MIN_DELAY_MS)
    }
    expect(ProviderRecovery.retryOptions(new InvalidRequestReason({ message: "400" }), 0).minDelayMs).toBeUndefined()
  })

  test("a probe that answers leaves a refusal standing, and the cadence never probes one", () => {
    const state = ProviderRecovery.exhausted({}, primary, 10_000, "refusal", refused)
    const due = state[ProviderRecovery.key(primary)]!.next
    expect(RecoveryCadence.dueRoutes(state, due)).toEqual([])
    expect(ProviderRecovery.probeAnswered(state, primary, due)).toBe(state)
    expect(RecoveryCadence.settled(state, primary, { kind: "ok" }, due, 0)).toBe(state)
    expect(ProviderRecovery.provenAlive(state, primary)).toBe(false)
  })

  test("a request refused on every try backs off by doubling to the thirty-minute cap, never resetting", () => {
    let state: ProviderRecovery.State = {}
    let at = 1_000_000
    for (let attempt = 0; attempt < 14; attempt++) {
      state = ProviderRecovery.exhausted(state, primary, at, "refusal", refused)
      const entry = state[ProviderRecovery.key(primary)]!
      expect(entry.failures).toBe(attempt + 2)
      expect(entry.next - at).toBe(ProviderRecovery.delayMs(attempt + 2))
      at = entry.next
      for (const route of RecoveryCadence.dueRoutes(state, at)) {
        state = RecoveryCadence.settled(state, route, { kind: "ok" }, at, 0)
      }
      at += 1
    }
    expect(state[ProviderRecovery.key(primary)]!.next - (at - 1)).toBe(0)
    expect(ProviderRecovery.delayMs(state[ProviderRecovery.key(primary)]!.failures)).toBe(ProviderRecovery.MAX_DELAY_MS)
  })

  test("an outage a probe cleared keeps counting when the next real request fails", () => {
    const down = ProviderRecovery.exhausted({}, primary, 10_000, "outage", "Transport: connection reset")
    const probed = RecoveryCadence.settled(down, primary, { kind: "ok" }, 20_000, 0)
    expect(ProviderRecovery.provenAlive(probed, primary)).toBe(true)
    const again = ProviderRecovery.exhausted(probed, primary, 21_000, "outage", "ProviderInternal HTTP 500")
    expect(again[ProviderRecovery.key(primary)]!.failures).toBe(3)
    expect(again[ProviderRecovery.key(primary)]!.next - 21_000).toBe(ProviderRecovery.delayMs(3))
  })

  test("a real reply ends the refusal and resets the next failure to the first step", () => {
    let state: ProviderRecovery.State = {}
    for (let attempt = 0; attempt < 6; attempt++)
      state = ProviderRecovery.exhausted(state, primary, 0, "refusal", refused)
    const served = ProviderRecovery.served(state, primary, 100_000)
    const entry = served[ProviderRecovery.key(primary)]!
    expect(entry.refusal).toBeUndefined()
    expect(entry.servedAt).toBe(100_000)
    expect(ProviderRecovery.provenAlive(served, primary)).toBe(true)
    const fresh = ProviderRecovery.exhausted(served, primary, 200_000, "refusal", refused)
    expect(fresh[ProviderRecovery.key(primary)]!.failures).toBe(2)
    expect(fresh[ProviderRecovery.key(primary)]!.next - 200_000).toBe(ProviderRecovery.delayMs(2))
  })

  test("the refusal mark and the served stamp survive a settings-store round trip; garbage does not", () => {
    const refusal = ProviderRecovery.exhausted({}, primary, 0, "refusal", refused)
    expect(ProviderRecovery.decode(JSON.parse(JSON.stringify(refusal)))).toEqual(refusal)
    const served = ProviderRecovery.served(refusal, primary, 50_000)
    expect(ProviderRecovery.decode(JSON.parse(JSON.stringify(served)))).toEqual(served)
    const dirty = { [ProviderRecovery.key(primary)]: { failures: 2, next: 5, refusal: "yes", servedAt: "now" } }
    expect(ProviderRecovery.decode(dirty)[ProviderRecovery.key(primary)]).toEqual({ failures: 2, next: 5 })
  })
})

describe("the stranded verdict", () => {
  test("an attempt that never dispatched accuses the model of NOTHING", () => {
    const stallTimeoutMs = 420_000
    expect(ProviderRecovery.stranded({ dispatchedAt: undefined, now: 10_000_000, stallTimeoutMs })).toBe(false)
  })

  test("a dispatch that really did hang IS filed, measured from the moment it went out", () => {
    const stallTimeoutMs = 420_000
    expect(ProviderRecovery.stranded({ dispatchedAt: 1_000_000, now: 1_000_000 + 419_999, stallTimeoutMs })).toBe(false)
    expect(ProviderRecovery.stranded({ dispatchedAt: 1_000_000, now: 1_000_000 + 420_000, stallTimeoutMs })).toBe(true)
    const admittedAt = 0
    expect(
      ProviderRecovery.stranded({ dispatchedAt: admittedAt + 600_000, now: admittedAt + 900_000, stallTimeoutMs }),
    ).toBe(false)
  })
})
