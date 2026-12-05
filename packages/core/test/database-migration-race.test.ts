import path from "node:path"
import { describe, expect, test } from "bun:test"
import { Database as BunSqlite } from "bun:sqlite"
import { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { layer as sqliteLayer } from "#sqlite"
import { sql } from "drizzle-orm"
import { Cause, Effect, Exit } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { DatabaseMigration } from "@novaclaw/core/database/migration"
import { migrations } from "@novaclaw/core/database/migration.gen"
import { tmpdir } from "./fixture/tmpdir"

function failureOf<A, E>(exit: Exit.Exit<A, E>): Cause.Cause<E> {
  if (!Exit.isFailure(exit)) throw new Error("expected a failure, got a success")
  return exit.cause
}


const makeDatabase = EffectDrizzleSqlite.makeWithDefaults()
type Db = Effect.Success<typeof makeDatabase>

const onConnection = <A, E>(file: string, busyTimeoutMs: number, body: (db: Db) => Effect.Effect<A, E>) =>
  Effect.runPromiseExit(
    Effect.gen(function* () {
      const db = yield* makeDatabase
      yield* db.run("PRAGMA journal_mode = WAL").pipe(Effect.ignore)
      yield* db.run(`PRAGMA busy_timeout = ${busyTimeoutMs}`)
      return yield* body(db)
    }).pipe(Effect.provide(sqliteLayer({ filename: file })), Effect.scoped),
  )

const tableNames = (db: Db) =>
  db.all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)

function inspect(file: string) {
  const db = new BunSqlite(file, { readonly: true })
  try {
    return {
      tables: (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
        (row) => row.name,
      ),
      recorded: (db.query("SELECT id FROM migration").all() as { id: string }[]).map((row) => row.id),
    }
  } finally {
    db.close()
  }
}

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

describe("two openers of one database file", () => {
  test("🔴 a contended DATA statement retries OFF the event loop — it neither freezes the thread nor fails", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")
    await onConnection(file, 0, (db) => db.run(sql`create table t (id integer primary key, v text)`))

    let heartbeatTicks = 0
    const heartbeat = setInterval(() => (heartbeatTicks += 1), 25)
    const release = withWriteLock(file, () => new Promise<void>((resolve) => setTimeout(resolve, 300)))
    await new Promise((resolve) => setTimeout(resolve, 50))

    const result = await onConnection(file, 0, (db) => db.run(sql`insert into t (v) values ('x')`))
    await release
    clearInterval(heartbeat)

    expect(Exit.isSuccess(result)).toBe(true)
    expect(heartbeatTicks).toBeGreaterThanOrEqual(4)
  })

  test("🔴 the twin: a decision read OUTSIDE the write transaction is stale by the time it is acted on", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")

    const seen = await onConnection(file, 5_000, tableNames)
    if (!Exit.isSuccess(seen)) throw new Error(`the probe read failed:\n${Cause.pretty(seen.cause)}`)
    expect(seen.value).toEqual([])

    const winner = await onConnection(file, 5_000, (db) => DatabaseMigration.apply(db))
    expect(Exit.isSuccess(winner)).toBe(true)

    const loser = await onConnection(file, 5_000, (db) =>
      db.run(sql`CREATE TABLE ${sql.identifier("migration")} (id TEXT PRIMARY KEY, time_completed INTEGER NOT NULL)`),
    )
    expect(Cause.pretty(failureOf(loser))).toMatch(/already exists/i)
  })

  test("the decision is taken under the write lock, so the second opener is refused rather than misled", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")
    expect(Exit.isSuccess(await onConnection(file, 5_000, (db) => DatabaseMigration.apply(db)))).toBe(true)

    const outcome = await withWriteLock(file, async () => {
      const read = await onConnection(file, 50, tableNames)
      expect(Exit.isSuccess(read)).toBe(true)

      return await onConnection(file, 50, (db) => DatabaseMigration.apply(db))
    })
    expect(Cause.pretty(failureOf(outcome))).toMatch(/SQLITE_BUSY|database is locked/i)

    expect(Exit.isSuccess(await onConnection(file, 5_000, (db) => DatabaseMigration.apply(db)))).toBe(true)
    const after = inspect(file)
    expect(after.tables).toContain("session")
    expect(after.recorded.length).toBe(migrations.length)
    expect(new Set(after.recorded).size).toBe(after.recorded.length)
  })

  test("the CONTROL: one opener on its own is unchanged, and a second run of it is a no-op", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")

    expect(Exit.isSuccess(await onConnection(file, 5_000, (db) => DatabaseMigration.apply(db)))).toBe(true)
    const first = inspect(file)
    expect(first.tables).toContain("session")
    expect(first.tables).toContain("migration")
    expect(first.recorded.length).toBe(migrations.length)

    expect(Exit.isSuccess(await onConnection(file, 5_000, (db) => DatabaseMigration.apply(db)))).toBe(true)
    expect(inspect(file)).toEqual(first)
  })
})

describe("the refusal names the real cause", () => {
  test("🔴 contention refuses as `busy` and never sends the user to downgrade", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")

    const written: string[] = []
    const original = process.stderr.write.bind(process.stderr)
    const exit = await withWriteLock(file, async () => {
      process.stderr.write = ((chunk: unknown) => {
        written.push(String(chunk))
        return true
      }) as typeof process.stderr.write
      try {
        return await Effect.runPromiseExit(
          Effect.gen(function* () {
            return (yield* Database.Service).db
          }).pipe(Effect.provide(Database.layerFromPath(file)), Effect.scoped),
        )
      } finally {
        process.stderr.write = original
      }
    })

    const cause = failureOf(exit)
    const squashed = Cause.squash(cause)
    if (!(squashed instanceof Database.Unusable))
      throw new Error(`expected a named refusal, got:
${Cause.pretty(cause)}`)

    expect(squashed.fault.kind).not.toBe("migration")
    expect(squashed.fault.kind).toBe("busy")
    expect(squashed.fault.path).toBe(file)

    const stderr = written.join("")
    expect(stderr).toContain("Another NovaClaw is already using this database file")
    expect(stderr).toContain("Nothing was moved, renamed or deleted")
    expect(stderr).not.toContain("Install the NovaClaw version you were running before")
    expect(stderr).toContain("Close the other one")
  }, 20_000)

  test("🔴 a database that is already migrated opens even while another connection holds the write lock", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")
    const opened = await Effect.runPromiseExit(
      Effect.gen(function* () {
        return (yield* Database.Service).db
      }).pipe(Effect.provide(Database.layerFromPath(file)), Effect.scoped),
    )
    expect(Exit.isSuccess(opened), "the first open migrates schema and data").toBe(true)

    const previous = process.env.NOVACLAW_SKIP_MIGRATE
    process.env.NOVACLAW_SKIP_MIGRATE = "1"
    try {
      const exit = await withWriteLock(file, async () =>
        Effect.runPromiseExit(
          Effect.gen(function* () {
            return (yield* Database.Service).db
          }).pipe(Effect.provide(Database.layerFromPath(file)), Effect.scoped),
        ),
      )
      expect(Exit.isSuccess(exit)).toBe(true)
    } finally {
      if (previous === undefined) delete process.env.NOVACLAW_SKIP_MIGRATE
      else process.env.NOVACLAW_SKIP_MIGRATE = previous
    }
  }, 20_000)
})
