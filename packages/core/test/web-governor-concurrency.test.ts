import { describe, expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { Duration, Effect } from "effect"
import { eq } from "drizzle-orm"
import type { Database } from "@novaclaw/core/database/database"
import { DatabaseMigration } from "@novaclaw/core/database/migration"
import { WebGovernor } from "@novaclaw/core/web/governor"
import { WebHostBudgetTable } from "@novaclaw/core/web/budget.sql"

const makeDb = EffectDrizzleSqlite.makeWithDefaults()

const withDb = <A, E>(fn: (db: Database.Interface["db"]) => Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* makeDb
      yield* DatabaseMigration.apply(db)
      return yield* fn(db)
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })), Effect.scoped),
  )

const T0 = Date.UTC(2026, 6, 25, 12, 0, 0)

const governor = (db: Database.Interface["db"], limits: WebGovernor.ResolvedLimits, clock = { now: T0 }) => {
  const waits: number[] = []
  const service = WebGovernor.make({
    db,
    limits: () => Effect.succeed(limits),
    now: () =>
      Effect.gen(function* () {
        yield* Effect.sleep(Duration.millis(1))
        return clock.now
      }),
    sleep: (ms) =>
      Effect.sync(() => {
        waits.push(ms)
        clock.now += ms
      }),
    random: () => 0.5, // mid-jitter → the wait is passed through unchanged
  })
  return { service, waits, clock }
}

const ok = Effect.succeed("fetched")

const attempt = <A, E>(eff: Effect.Effect<A, E>): Effect.Effect<{ ok: boolean; message: string }> =>
  eff.pipe(
    Effect.map(() => ({ ok: true, message: "" })),
    Effect.catch((error: E) => Effect.succeed({ ok: false, message: String((error as Error)?.message ?? error) })),
  )

const spent = (db: Database.Interface["db"], host: string) =>
  db
    .select()
    .from(WebHostBudgetTable)
    .where(eq(WebHostBudgetTable.host, host))
    .get()
    .pipe(
      Effect.orDie,
      Effect.map((row) => row?.count ?? 0),
    )

describe("WebGovernor.guard under concurrency", () => {
  test("N parallel reads of ONE host cannot exceed the daily cap", async () => {
    const out = await withDb((db) =>
      Effect.gen(function* () {
        const g = governor(db, { intervalMs: 1, burst: 10, dailyLimit: 2 })
        const results = yield* Effect.all(
          Array.from({ length: 6 }, (_, i) =>
            g.service.guard({ url: `https://swarm.test/${i}`, fetch: ok }).pipe(attempt),
          ),
          { concurrency: "unbounded" },
        )
        return { allowed: results.filter((r) => r.ok).length, charged: yield* spent(db, "swarm.test") }
      }),
    )
    expect(out.allowed).toBe(2)
    expect(out.charged).toBe(2)
  })

  test("CONTROL: the same six reads issued SEQUENTIALLY behave identically", async () => {
    const out = await withDb((db) =>
      Effect.gen(function* () {
        const g = governor(db, { intervalMs: 1, burst: 10, dailyLimit: 2 })
        const results: boolean[] = []
        for (let i = 0; i < 6; i++)
          results.push((yield* g.service.guard({ url: `https://swarm.test/${i}`, fetch: ok }).pipe(attempt)).ok)
        return { allowed: results.filter(Boolean).length, charged: yield* spent(db, "swarm.test") }
      }),
    )
    expect(out.allowed).toBe(2)
    expect(out.charged).toBe(2)
  })

  test("CONTROL: a second host's budget is untouched by the first host's swarm", async () => {
    const out = await withDb((db) =>
      Effect.gen(function* () {
        const g = governor(db, { intervalMs: 1, burst: 10, dailyLimit: 2 })
        const results = yield* Effect.all(
          [
            ...Array.from({ length: 5 }, (_, i) => g.service.guard({ url: `https://a.test/${i}`, fetch: ok })),
            ...Array.from({ length: 5 }, (_, i) => g.service.guard({ url: `https://b.test/${i}`, fetch: ok })),
          ].map(attempt),
          { concurrency: "unbounded" },
        )
        return {
          allowed: results.filter((r) => r.ok).length,
          a: yield* spent(db, "a.test"),
          b: yield* spent(db, "b.test"),
        }
      }),
    )
    expect(out.a).toBe(2)
    expect(out.b).toBe(2)
    expect(out.allowed).toBe(4)
  })

  test("parallel reads of one host are PACED apart, not released as one burst", async () => {
    const out = await withDb((db) =>
      Effect.gen(function* () {
        const g = governor(db, { intervalMs: 1000, burst: 1, dailyLimit: 50 })
        yield* Effect.all(
          Array.from({ length: 3 }, (_, i) => g.service.guard({ url: `https://paced.test/${i}`, fetch: ok })),
          { concurrency: "unbounded" },
        )
        return { waits: g.waits, charged: yield* spent(db, "paced.test") }
      }),
    )
    expect(out.charged).toBe(3)
    expect(out.waits).toHaveLength(2)
    expect(out.waits.every((wait) => wait > 0)).toBe(true)
  })
})
