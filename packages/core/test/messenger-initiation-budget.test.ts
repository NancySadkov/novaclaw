import { describe, expect, test } from "bun:test"
import nodeFs from "node:fs"
import nodePath from "node:path"
import { sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { MessengerStore } from "@novaclaw/core/messenger/store"
import { testEffect } from "./lib/effect"
import { tmpdir } from "./fixture/tmpdir"


const graph = LayerNode.group([Database.node, MessengerStore.node])
const it = testEffect(AppNodeBuilder.build(graph))

const overFile = (file: string) =>
  Layer.fresh(AppNodeBuilder.build(graph, [[Database.node, Database.layerFromPath(file)]]))

const discardDb = (file: string) => {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      nodeFs.rmSync(`${file}${suffix}`, { force: true })
    } catch {
      // best effort — see above
    }
  }
}

const CAP = 3

const DAY = 24 * 60 * 60_000
const NOON = Date.UTC(2026, 6, 31, 12)

const rows = Effect.gen(function* () {
  const { db } = yield* Database.Service
  return yield* db.all<{ scope: string; day: string; count: number }>(
    sql`SELECT scope, day, "count" AS count FROM messenger_initiation`,
  )
})

describe("MessengerStore.initiationDay", () => {
  test("a day is the UTC calendar date — not the machine's, and not the user's", () => {
    expect(MessengerStore.initiationDay(NOON)).toBe("2026-07-31")
    expect(MessengerStore.initiationDay(Date.UTC(2026, 6, 31, 23, 59, 59, 999))).toBe("2026-07-31")
    expect(MessengerStore.initiationDay(Date.UTC(2026, 7, 1, 0, 0, 0, 0))).toBe("2026-08-01")
    expect(MessengerStore.initiationDay(Date.UTC(2026, 6, 31, 0))).toBe(MessengerStore.initiationDay(NOON))
  })

  test("ISO dates sort lexicographically the way they sort chronologically", () => {
    const days = [NOON - DAY, NOON, NOON + DAY, NOON + 400 * DAY].map(MessengerStore.initiationDay)
    expect([...days].sort()).toEqual(days)
    expect(days.every((day) => /^\d{4}-\d{2}-\d{2}$/.test(day))).toBe(true)
  })
})

describe("MessengerStore.chargeInitiation", () => {
  it.live("spends the day's slots one at a time and then says the day is gone", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      for (let spent = 1; spent <= CAP; spent++) {
        const charge = yield* store.chargeInitiation({ at: NOON, cap: CAP })
        expect(charge).toEqual({ kind: "charged", used: spent, day: "2026-07-31" })
      }
      expect(yield* store.chargeInitiation({ at: NOON, cap: CAP })).toEqual({ kind: "exhausted" })
      expect(yield* store.chargeInitiation({ at: NOON, cap: CAP })).toEqual({ kind: "exhausted" })
      expect(yield* rows).toEqual([{ scope: "global", day: "2026-07-31", count: CAP }])
    }),
  )

  it.live("a cap of zero grants nothing — not even the day's first", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      expect(yield* store.chargeInitiation({ at: NOON, cap: 0 })).toEqual({ kind: "exhausted" })
      expect(yield* rows).toEqual([])
      expect((yield* store.chargeInitiation({ at: NOON, cap: CAP })).kind).toBe("charged")
    }),
  )

  it.live("the budget is GLOBAL — one row, whatever else the instance is doing", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      yield* store.chargeInitiation({ at: NOON, cap: CAP })
      yield* store.chargeInitiation({ at: NOON + 60_000, cap: CAP })
      const all = yield* rows
      expect(all).toHaveLength(1)
      expect(all[0]?.scope).toBe(MessengerStore.INITIATION_SCOPE)
    }),
  )

  it.live("a new UTC day is a fresh budget", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      for (let spent = 0; spent < CAP; spent++) yield* store.chargeInitiation({ at: NOON, cap: CAP })
      expect(yield* store.chargeInitiation({ at: NOON, cap: CAP })).toEqual({ kind: "exhausted" })
      const tomorrow = yield* store.chargeInitiation({ at: NOON + DAY, cap: CAP })
      expect(tomorrow).toEqual({ kind: "charged", used: 1, day: "2026-08-01" })
      expect(yield* rows).toEqual([{ scope: "global", day: "2026-08-01", count: 1 }])
    }),
  )

  it.live("a clock that jumps BACKWARDS does not mint a second budget for one real day", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      for (let spent = 0; spent < CAP; spent++) yield* store.chargeInitiation({ at: NOON + DAY, cap: CAP })
      expect(yield* store.chargeInitiation({ at: NOON, cap: CAP })).toEqual({ kind: "exhausted" })
      expect(yield* store.chargeInitiation({ at: NOON - 30 * DAY, cap: CAP })).toEqual({ kind: "exhausted" })
      expect(yield* rows).toEqual([{ scope: "global", day: "2026-08-01", count: CAP }])
    }),
  )

  it.live("an unreadable counter FAILS — it never answers `charged` and never answers `exhausted`", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const { db } = yield* Database.Service
      yield* db.run("DROP TABLE messenger_initiation")

      const outcome = yield* store.chargeInitiation({ at: NOON, cap: CAP }).pipe(
        Effect.map((charge) => ({ answered: true as const, charge })),
        Effect.catch((error) => Effect.succeed({ answered: false as const, error })),
      )
      expect(outcome.answered).toBe(false)
      if (!outcome.answered) {
        expect(outcome.error._tag).toBe("MessengerStore.Unavailable")
        expect(outcome.error.read).toContain("chargeInitiation")
      }

      const attempt = yield* MessengerStore.attempted(store.chargeInitiation({ at: NOON, cap: CAP }))
      expect(attempt.read).toBe(false)
      expect(attempt.value).toBeUndefined()
    }),
  )

  it.live("the budget survives the store that spent it — a second store over one file resumes it", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir()),
        (handle) => Effect.promise(() => handle[Symbol.asyncDispose]()),
      )
      const file = nodePath.join(dir.path, "initiation.db")
      const first = yield* Effect.gen(function* () {
        const store = yield* MessengerStore.Service
        for (let spent = 0; spent < CAP; spent++)
          expect((yield* store.chargeInitiation({ at: NOON, cap: CAP })).kind).toBe("charged")
        return store
      }).pipe(Effect.scoped, Effect.provide(overFile(file)))

      yield* Effect.gen(function* () {
        const store = yield* MessengerStore.Service
        expect(store).not.toBe(first)
        expect(yield* store.chargeInitiation({ at: NOON, cap: CAP })).toEqual({ kind: "exhausted" })
        expect((yield* store.chargeInitiation({ at: NOON + DAY, cap: CAP })).kind).toBe("charged")
      }).pipe(Effect.scoped, Effect.provide(overFile(file)))
      yield* Effect.sync(() => discardDb(file))
    }).pipe(Effect.scoped),
  )

  it.live("concurrent charges never oversell the day", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const results = yield* Effect.all(
        Array.from({ length: CAP * 4 }, () => store.chargeInitiation({ at: NOON, cap: CAP })),
        { concurrency: "unbounded" },
      )
      expect(results.filter((result) => result.kind === "charged")).toHaveLength(CAP)
      const used = results.flatMap((result) => (result.kind === "charged" ? [result.used] : []))
      expect([...used].sort((a, b) => a - b)).toEqual(Array.from({ length: CAP }, (_, index) => index + 1))
    }),
  )
})


const STORE_SOURCE = nodeFs.readFileSync(nodePath.join(import.meta.dir, "../src/messenger/store.ts"), "utf8")

const implementation = (name: string): string => {
  const start = STORE_SOURCE.indexOf(`Effect.fn("MessengerStore.${name}")`)
  if (start < 0) return ""
  const next = STORE_SOURCE.indexOf(`Effect.fn("MessengerStore.`, start + 1)
  return STORE_SOURCE.slice(start, next < 0 ? undefined : next)
}

const statements = (source: string): string[] =>
  [...source.matchAll(/\bdb\s*\.\s*(select|insert|update|delete|run|all|get)\b/g)].map((match) => match[1]!)

describe("charging the daily budget is ONE statement", () => {
  const body = implementation("chargeInitiation")

  test("the scan can see the store source at all", () => {
    expect(body).toContain("MessengerInitiationTable")
    expect(implementation("chargeInitiation")).not.toBe("")
  })

  test("it issues exactly one database statement — no read-then-write window", () => {
    expect(statements(body)).toEqual(["insert"])
  })

  test("the cap is tested INSIDE that statement, and the day rolls over only forward", () => {
    expect(body).toContain("setWhere:")
    expect(body).toContain(`${"$"}{count} < ${"$"}{input.cap}`)
    expect(body).toContain(`CASE WHEN ${"$"}{today} > ${"$"}{day} THEN 1 ELSE ${"$"}{count} + 1 END`)
  })

  test("it never reads the clock for itself", () => {
    expect(body).not.toContain("Date.now()")
    expect(body).toContain("initiationDay(input.at)")
  })
})

describe("the atomicity ratchet actually bites (negative control)", () => {
  test("a read-then-write rewrite is what the statement scan reports", () => {
    const rogue = `Effect.fn("MessengerStore.chargeInitiation")(function* (input) {
        const row = yield* db.select().from(MessengerInitiationTable).get()
        if ((row?.count ?? 0) >= input.cap) return { kind: "exhausted" }
        yield* db.insert(MessengerInitiationTable).values({ count: (row?.count ?? 0) + 1 }).run()
      })`
    expect(statements(rogue)).toEqual(["select", "insert"])
    expect(statements(rogue)).not.toEqual(["insert"])
  })

  test("a wall-clock read inside the charge is what the clock check reports", () => {
    const rogue = `const today = initiationDay(${"Date.now" + "()"})`
    expect(rogue).toContain("Date.now()")
    expect(rogue).not.toContain("initiationDay(input.at)")
  })
})
