import { describe, expect, test } from "bun:test"
import { CommunitySearch } from "@novaclaw/core/community/search"
import { CommunityWork } from "@novaclaw/core/community/work"
import { readFileSync } from "node:fs"


const proven = (over: Partial<CommunitySearch.Query> = {}): CommunitySearch.Query => {
  const base = { id: "q1", terms: "gguf 7b", ttl: CommunitySearch.DEFAULT_TTL, origin: "nid_asker", ...over }
  if (typeof over.nonce === "number") return base as CommunitySearch.Query
  const nonce = CommunityWork.solve(CommunitySearch.workBytes(base))
  if (nonce === undefined) throw new Error("could not solve the query work")
  return { ...base, nonce }
}

const query = proven

const context = (over: { now?: number; self?: string } = {}) => ({
  self: over.self ?? "nid_me",
  seen: new CommunitySearch.Seen(),
  throttle: new CommunitySearch.Throttle(),
  now: over.now ?? 1_700_000_000_000,
})

describe("CommunitySearch.consider", () => {
  test("forwards a fresh query with one hop spent", () => {
    const verdict = CommunitySearch.consider(query(), context())
    expect(verdict.forward).toBe(true)
    if (verdict.forward) expect(verdict.next.ttl).toBe(CommunitySearch.DEFAULT_TTL - 1)
  })

  test("🔴 THE cycle killer: the same id arriving twice is refused", () => {
    const ctx = context()
    expect(CommunitySearch.consider(query(), ctx).forward).toBe(true)
    expect(CommunitySearch.consider(query(), ctx)).toEqual({ forward: false, reason: "duplicate" })
  })

  test("🔴 a refused query is still REMEMBERED, or the refusal is per-neighbour", () => {
    const ctx = context()
    expect(CommunitySearch.consider(query({ ttl: 1 }), ctx)).toEqual({ forward: false, reason: "expired" })
    expect(CommunitySearch.consider(query({ ttl: 4 }), ctx)).toEqual({ forward: false, reason: "duplicate" })
  })

  test("🔴 TTL bounds the blast radius even when nothing is duplicated", () => {
    let hops = 0
    let current = query({ ttl: 3 })
    for (let i = 0; i < 10; i++) {
      const verdict = CommunitySearch.consider(current, context({ self: `nid_hop${i}` }))
      if (!verdict.forward) break
      hops++
      current = proven({ ...verdict.next, id: `q-${i}`, nonce: undefined })
    }
    expect(hops).toBe(2)
  })

  test("🔴 the throttle is keyed on ORIGIN, not on the sender", () => {
    const ctx = context()
    const verdicts = Array.from({ length: 14 }, (_, i) => CommunitySearch.consider(query({ id: `flood-${i}` }), ctx))
    expect(verdicts.filter((v) => v.forward)).toHaveLength(10)
    expect(verdicts.filter((v) => !v.forward && v.reason === "throttled")).toHaveLength(4)
  })

  test("we never relay our OWN query back into the network", () => {
    const verdict = CommunitySearch.consider(query({ origin: "nid_me" }), context({ self: "nid_me" }))
    expect(verdict).toEqual({ forward: false, reason: "own-query" })
  })
})

describe("CommunitySearch.Seen", () => {
  test("🔴 forgets after the window — a permanent set is a free memory attack", () => {
    const seen = new CommunitySearch.Seen(1_000)
    seen.remember("q1", 0)
    expect(seen.has("q1", 500)).toBe(true)
    expect(seen.has("q1", 2_000)).toBe(false)

    for (let i = 0; i < 100; i++) seen.remember(`old-${i}`, 0)
    seen.prune(5_000)
    expect(seen.size).toBe(0)
  })
})

describe("CommunitySearch.widen", () => {
  test("a satisfied wave costs nothing more", () => {
    expect(CommunitySearch.widen({ results: 5, wanted: 5, asked: 3, available: 50 })).toBe(0)
  })

  test("🔴 widening DOUBLES rather than jumping to everyone", () => {
    expect(CommunitySearch.widen({ results: 0, wanted: 5, asked: 3, available: 50 })).toBe(3)
    expect(CommunitySearch.widen({ results: 1, wanted: 5, asked: 6, available: 50 })).toBe(6)
    expect(CommunitySearch.widen({ results: 0, wanted: 5, asked: 8, available: 10 })).toBe(2)
    expect(CommunitySearch.widen({ results: 0, wanted: 5, asked: 10, available: 10 })).toBe(0)
  })
})

describe("a hostile TTL", () => {
  test("🔴 an incoming hop count is CLAMPED, not trusted", () => {
    const seen = new CommunitySearch.Seen()
    const throttle = new CommunitySearch.Throttle()
    const hostile = proven({ id: "q1", terms: "anything", ttl: 1_000_000, origin: "nid_them" })

    const verdict = CommunitySearch.consider(hostile, { self: "nid_us", seen, throttle, now: 1 })
    expect(verdict.forward).toBe(true)
    if (!verdict.forward) throw new Error("expected a forward")
    expect(verdict.next.ttl).toBeLessThanOrEqual(CommunitySearch.DEFAULT_TTL)
    expect(verdict.next.ttl).toBe(CommunitySearch.DEFAULT_TTL - 1)
  })

  test("an honest hop count is left alone, and still dies", () => {
    const seen = new CommunitySearch.Seen()
    const throttle = new CommunitySearch.Throttle()
    const short = CommunitySearch.consider(proven({ id: "q2", terms: "x", ttl: 2, origin: "nid_them" }), {
      self: "nid_us",
      seen,
      throttle,
      now: 1,
    })
    expect(short.forward && short.next.ttl).toBe(1)
    expect(
      CommunitySearch.consider(proven({ id: "q3", terms: "x", ttl: 1, origin: "nid_them" }), {
        self: "nid_us",
        seen,
        throttle,
        now: 1,
      }),
    ).toEqual({ forward: false, reason: "expired" })
  })

  test("🔴 a VARYING origin no longer buys a free flood — the throttle could not see it", () => {
    const ctx = context()
    const unproven = Array.from({ length: 20 }, (_, i) => ({
      id: `flood-${i}`,
      terms: "x",
      ttl: 3,
      origin: `nid_fresh-${i}`,
      nonce: 0,
    }))
    const verdicts = unproven.map((q) => CommunitySearch.consider(q, ctx))
    expect(verdicts.every((v) => !v.forward && v.reason === "unproven")).toBe(true)

    expect(ctx.seen.size).toBe(0)

    const honest = unproven.map((q) => CommunitySearch.consider(proven({ ...q, nonce: undefined }), ctx))
    expect(honest.some((v) => v.forward)).toBe(true)
  })

  test("🔴 the throttle's own table has a ceiling", () => {
    const throttle = new CommunitySearch.Throttle(10, 10_000, 100)
    for (let i = 0; i < 5_000; i++) throttle.allow(`nid_origin-${i}`, 1)
    expect(throttle.size).toBeLessThanOrEqual(100)
  })

  test("🔴 the dedup set has a CEILING — its prune was never called", () => {
    const seen = new CommunitySearch.Seen(CommunitySearch.SEEN_TTL_MS, 500)
    for (let i = 0; i < 20_000; i++) seen.remember(`q-${i}`, 1)
    expect(seen.size).toBeLessThanOrEqual(500)
    seen.remember("recent", 1)
    expect(seen.has("recent", 1)).toBe(true)
  })

  test("🔴 EVERY module that dials a peer shares the answer ceiling", () => {
    const dialers = ["sync.ts", "search.ts"]
    for (const file of dialers) {
      const source = readFileSync(new URL(`../src/community/${file}`, import.meta.url), "utf8")
      expect(source, `${file} reads a peer answer without the shared dial`).toContain("askPeerJson(")
      expect(source, `${file} does not state its own ceiling`).toContain("ceilingBytes")
      expect(source, `${file} declares its own copy of the limit`).not.toContain("MAX_PEER_RESPONSE_BYTES = ")
      expect(source, `${file} reads response.json directly again`).not.toContain("response.json")
    }

    const search = readFileSync(new URL("../src/community/search.ts", import.meta.url), "utf8")
    expect(search).toContain("slice(0, MAX_CHANNELS_PER_ANSWER)")
  })
})
