import path from "node:path"
import { describe, expect, test } from "bun:test"
import { Database as BunSqlite } from "bun:sqlite"
import { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { layer as sqliteLayer } from "#sqlite"
import { sql } from "drizzle-orm"
import { Cause, Deferred, Duration, Effect, Exit, Fiber } from "effect"
import { DatabaseMigration } from "@novaclaw/core/database/migration"
import { tmpdir } from "./fixture/tmpdir"


const makeDatabase = EffectDrizzleSqlite.makeWithDefaults()
type Db = Effect.Success<typeof makeDatabase>

const failureOf = <A, E>(exit: Exit.Exit<A, E>): Cause.Cause<E> => {
  if (!Exit.isFailure(exit)) throw new Error("expected a failure, got a success")
  return exit.cause
}

const onConnection = <A, E>(file: string, busyTimeoutMs: number, body: (db: Db) => Effect.Effect<A, E>) =>
  Effect.runPromiseExit(
    Effect.gen(function* () {
      const db = yield* makeDatabase
      yield* db.run("PRAGMA journal_mode = WAL").pipe(Effect.ignore)
      yield* db.run(`PRAGMA busy_timeout = ${busyTimeoutMs}`)
      return yield* body(db)
    }).pipe(Effect.provide(sqliteLayer({ filename: file })), Effect.scoped),
  )

const captured = async (body: () => Promise<void>): Promise<string> => {
  const written: string[] = []
  const original = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: unknown) => {
    written.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    await body()
  } finally {
    process.stderr.write = original
  }
  return written.join("")
}

const SITE = /packages\/core\/test\/database-lock-tracking\.test\.ts:\d+/

async function withWriteLock<A>(file: string, body: () => Promise<A>): Promise<A> {
  const holder = new BunSqlite(file)
  holder.run("PRAGMA busy_timeout = 0")
  holder.run("BEGIN IMMEDIATE")
  try {
    return await body()
  } finally {
    try {
      holder.run("ROLLBACK")
    } finally {
      holder.close()
    }
  }
}

const table = (db: Db) => db.run(sql`create table t (id integer primary key, v text)`)

describe("the write lock, and who it is refused to", () => {
  test("🔴 an ordinary contended BEGIN IMMEDIATE waits for the lock and succeeds", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")
    expect(Exit.isSuccess(await onConnection(file, 0, table))).toBe(true)

    const holder = new BunSqlite(file)
    holder.run("PRAGMA busy_timeout = 0")
    holder.run("BEGIN IMMEDIATE")
    let ticks = 0
    const heartbeat = setInterval(() => (ticks += 1), 25)
    setTimeout(() => {
      holder.run("ROLLBACK")
      holder.close()
    }, 300)
    const exit = await onConnection(file, 0, (db) =>
      db.transaction((tx) => tx.run(sql`insert into t (v) values ('x')`), { behavior: "immediate" }),
    )
    clearInterval(heartbeat)

    expect(Exit.isSuccess(exit)).toBe(true)
    expect(ticks).toBeGreaterThanOrEqual(4)
  }, 20_000)

  test("🔴 the migration's own transaction still refuses at once, and the refusal names its caller", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")
    expect(Exit.isSuccess(await onConnection(file, 5_000, (db) => DatabaseMigration.apply(db)))).toBe(true)

    let exit: Exit.Exit<unknown, unknown> = Exit.void
    const stderr = await withWriteLock(file, async () => {
      return await captured(async () => {
        exit = await onConnection(file, 50, (db) => DatabaseMigration.apply(db))
      })
    })

    const printed = Cause.pretty(failureOf(exit))
    expect(printed).toMatch(/database is locked/)
    expect(printed).toMatch(/begin immediate at packages\/core\/(?:src|test)\/[^\s:]+:\d+/)
    expect(stderr).toMatch(/\[lock\] refused stmt=begin immediate at=packages\/core\/(?:src|test)\/[^\s:]+:\d+/)
    expect(stderr).toContain("localHold=none")
  }, 20_000)

  test("🔴 a lock held long enough to refuse somebody reports its release, its duration and its caller", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")
    expect(Exit.isSuccess(await onConnection(file, 0, table))).toBe(true)

    let exit: Exit.Exit<unknown, unknown> = Exit.void
    const stderr = await captured(async () => {
      exit = await onConnection(file, 5_000, (db) =>
        db.transaction(() => Effect.sleep(Duration.millis(1_100)), { behavior: "immediate" }),
      )
    })

    expect(Exit.isSuccess(exit)).toBe(true)
    expect(stderr).toMatch(new RegExp(`\\[lock\\] released held=\\d{4,}ms site=${SITE.source}`))
  }, 20_000)

  test("🔴 the connection permit is acquired with ONE acquire/release idiom — never take-then-register", async () => {
    for (const driver of ["../src/database/sqlite.bun.ts", "../src/database/sqlite.node.ts"]) {
      const source = await Bun.file(new URL(driver, import.meta.url)).text()
      expect(source, `${driver}: the permit lives in ConnectionPermit, one idiom for every driver`).toContain(
        "ConnectionPermit.make(connection)",
      )
      expect(source, `${driver}: a driver that takes the permit itself can skip the release`).not.toContain(
        "semaphore.take(",
      )
    }
    const permit = await Bun.file(new URL("../src/database/connection-permit.ts", import.meta.url)).text()
    const start = permit.indexOf("const transactionAcquirer")
    expect(start, "no transactionAcquirer found — repoint this ratchet").toBeGreaterThan(-1)
    const acquirer = permit.slice(start, start + 600)
    expect(acquirer, "the permit's release must be owned by acquireRelease").toContain(
      "Effect.acquireRelease(\n      claimed(",
    )
    expect(acquirer.indexOf("abandon(claim)"), "the release is the acquireRelease finalizer").toBeGreaterThan(
      acquirer.indexOf("Effect.acquireRelease("),
    )
    expect(
      permit.split("semaphore.take(").length - 1,
      "the permit is taken in ONE place, which records its claim before it can be interrupted",
    ).toBe(1)
    expect(permit, "the one take marks its claim inside the same uninterruptible step").toContain(
      "Effect.uninterruptibleMask((restore) =>\n        restore(semaphore.take(1)).pipe(",
    )
    expect(
      permit.split("semaphore.release(").length - 1,
      "the permit is given back only by the claim's own two exits",
    ).toBe(2)
  })

  test("🔴 a transaction holds the write lock BEFORE its first write — the default is IMMEDIATE", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "default-begin.db")
    const opened = Deferred.makeUnsafe<void>()
    const release = Deferred.makeUnsafe<void>()

    const running = Effect.runFork(
      Effect.gen(function* () {
        const db = yield* makeDatabase
        yield* db.transaction(() =>
          Effect.gen(function* () {
            yield* Deferred.succeed(opened, undefined)
            yield* Deferred.await(release)
          }),
        )
      }).pipe(Effect.provide(sqliteLayer({ filename: file })), Effect.scoped),
    )

    await Effect.runPromise(Deferred.await(opened))
    const holder = new BunSqlite(file)
    try {
      holder.run("PRAGMA busy_timeout = 0")
      let refused = false
      try {
        holder.run("CREATE TABLE probe (id integer)")
      } catch {
        refused = true
      }
      expect(
        refused,
        "the write lock was NOT held before the transaction's first write — the begin is deferred, and a " +
          "contended upgrade is the 30-second stall every other read queues behind",
      ).toBe(true)
    } finally {
      holder.close()
      await Effect.runPromise(Deferred.succeed(release, undefined))
      await Effect.runPromise(Fiber.await(running))
    }
  }, 20_000)
})
