import { describe, expect, test } from "bun:test"
import fsSync from "node:fs"
import path from "node:path"
import { Database as BunSqlite } from "bun:sqlite"
import { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { layer as sqliteLayer } from "#sqlite"
import { sql } from "drizzle-orm"
import { Cause, Context, Effect, Exit, Layer, Scope } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { DatabaseMigration } from "@novaclaw/core/database/migration"
import { migrations } from "@novaclaw/core/database/migration.gen"
import { tmpdir } from "./fixture/tmpdir"

const open = (file: string) =>
  Effect.runPromiseExit(
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      return db
    }).pipe(Effect.provide(Database.layerFromPath(file)), Effect.scoped),
  )

const preFix = (file: string) =>
  Effect.runPromiseExit(
    Effect.gen(function* () {
      const db = yield* EffectDrizzleSqlite.makeWithDefaults()
      yield* db.run("PRAGMA journal_mode = WAL")
      yield* db.run("PRAGMA synchronous = NORMAL")
      yield* db.run("PRAGMA busy_timeout = 5000")
      yield* db.run("PRAGMA cache_size = -64000")
      yield* db.run("PRAGMA foreign_keys = ON")
      yield* db.run("PRAGMA wal_checkpoint(PASSIVE)")
      yield* DatabaseMigration.apply(db)
      return db
    }).pipe(Effect.orDie, Effect.provide(sqliteLayer({ filename: file })), Effect.scoped),
  )

async function refusalOf(file: string): Promise<{ fault: Database.Fault; stderr: string }> {
  const written: string[] = []
  const original = process.stderr.write.bind(process.stderr)
  // eslint-disable-next-line
  process.stderr.write = ((chunk: unknown) => {
    written.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  let exit: Exit.Exit<unknown, unknown>
  try {
    exit = await open(file)
  } finally {
    process.stderr.write = original
  }
  if (Exit.isSuccess(exit)) throw new Error(`${file} was expected to refuse, and it opened`)
  const squashed = Cause.squash(exit.cause)
  if (!(squashed instanceof Database.Unusable))
    throw new Error(`${file} failed with something other than a named refusal:\n${Cause.pretty(exit.cause)}`)
  return { fault: squashed.fault, stderr: written.join("") }
}

const entries = (dir: string) => fsSync.readdirSync(dir).sort()

function writeUserDatabase(file: string, build: (db: BunSqlite) => void) {
  const db = new BunSqlite(file)
  try {
    build(db)
  } finally {
    db.close()
  }
}

describe("a database that does not exist yet", () => {
  test("is created and migrated — no fault, no warning, no extra files", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")
    expect(fsSync.existsSync(file)).toBe(false)

    const written: string[] = []
    const original = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: unknown) => {
      written.push(String(chunk))
      return true
    }) as typeof process.stderr.write
    let exit: Exit.Exit<unknown, unknown>
    try {
      exit = await open(file)
    } finally {
      process.stderr.write = original
    }

    expect(Exit.isSuccess(exit)).toBe(true)
    expect(written.join("")).not.toContain("[novaclaw]")
    expect(fsSync.existsSync(file)).toBe(true)

    const db = new BunSqlite(file, { readonly: true })
    try {
      const names = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
        (row) => row.name,
      )
      expect(names).toContain("session")
      expect(names).toContain("migration")
      const recorded = (db.query("SELECT id FROM migration").all() as { id: string }[]).map((row) => row.id)
      expect(recorded.length).toBe(migrations.length)
    } finally {
      db.close()
    }

    const twin = await preFix(path.join(dir.path, "second.db"))
    expect(Exit.isSuccess(twin)).toBe(true)
  })
})

describe("a database that cannot be opened", () => {
  test("a directory where the file belongs refuses as `unreadable`, and says how to move", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "occupied")
    fsSync.mkdirSync(file)

    expect(Exit.isFailure(await preFix(file))).toBe(true)

    const { fault, stderr } = await refusalOf(file)
    expect(fault.kind).toBe("unreadable")
    expect(fault.path).toBe(file)
    expect(fault.migration).toBeUndefined()
    expect(stderr).toContain("[novaclaw]")
    expect(stderr).toContain(file.replaceAll("\\", "/"))
    expect(stderr).toContain("Nothing was moved, renamed or deleted")
    expect(stderr).toContain("--home <dir>")
    expect(fsSync.statSync(file).isDirectory()).toBe(true)
    expect(entries(dir.path)).toEqual(["occupied"])
  })

  test("a parent that is a file refuses the same way", async () => {
    await using dir = await tmpdir()
    fsSync.writeFileSync(path.join(dir.path, "blocker"), "not a directory")
    const file = path.join(dir.path, "blocker", "novaclaw.db")

    expect(Exit.isFailure(await preFix(file))).toBe(true)
    const { fault } = await refusalOf(file)
    expect(fault.kind).toBe("unreadable")
    expect(entries(dir.path)).toEqual(["blocker"])
    expect(fsSync.readFileSync(path.join(dir.path, "blocker"), "utf8")).toBe("not a directory")
  })
})

describe("a database whose bytes are not a database", () => {
  test("refuses as `corrupt`, keeps the file byte-for-byte, and never offers to delete it", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")
    const garbage = Buffer.from("this is definitely not a sqlite image\n".repeat(64))
    fsSync.writeFileSync(file, garbage)

    expect(Exit.isFailure(await preFix(file))).toBe(true)

    const { fault, stderr } = await refusalOf(file)
    expect(fault.kind).toBe("corrupt")
    expect(Buffer.compare(garbage, fsSync.readFileSync(file))).toBe(0)
    expect(entries(dir.path)).toEqual(["novaclaw.db"])
    expect(stderr).toContain("Restore this file from a backup")
    expect(fault.repair.join(" ")).toContain("which is why NovaClaw will not do it for you")
  })
})

describe("a foreign database at our path", () => {
  test("refuses as `foreign`, names the tables it found, and leaves them alone", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")
    writeUserDatabase(file, (db) => {
      db.run("CREATE TABLE invoices (id TEXT PRIMARY KEY, total INTEGER)")
      db.run("CREATE TABLE customers (id TEXT PRIMARY KEY)")
      db.run("INSERT INTO invoices (id, total) VALUES ('inv-1', 4200)")
    })

    expect(Exit.isFailure(await preFix(file))).toBe(true)

    const { fault, stderr } = await refusalOf(file)
    expect(fault.kind).toBe("foreign")
    expect(fault.tables).toEqual(["customers", "invoices"])
    expect(stderr).toContain("customers, invoices")
    expect(entries(dir.path).filter((entry) => !entry.startsWith("novaclaw.db"))).toEqual([])

    const db = new BunSqlite(file, { readonly: true })
    try {
      expect((db.query("SELECT total FROM invoices WHERE id = 'inv-1'").get() as { total: number }).total).toBe(4200)
      const names = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
        (row) => row.name,
      )
      expect(names.sort()).toEqual(["customers", "invoices"])
    } finally {
      db.close()
    }
  })
})

describe("a migration that fails on a structurally valid database", () => {
  test("refuses as `migration`, names the id, and does not touch a byte of the user's data", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")
    writeUserDatabase(file, (db) => {
      db.run("CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT)")
      db.run("CREATE TABLE migration (id TEXT PRIMARY KEY, time_completed INTEGER NOT NULL)")
      db.run("INSERT INTO session (id, title) VALUES ('ses-1', 'the chat the user cares about')")
    })

    expect(Exit.isFailure(await preFix(file))).toBe(true)

    const { fault, stderr } = await refusalOf(file)
    expect(fault.kind).toBe("migration")
    expect(fault.migration).toBe(migrations[0]!.id)
    expect(stderr).toContain(migrations[0]!.id)
    expect(stderr).toContain("Install the NovaClaw version you were running before")

    expect(entries(dir.path).filter((entry) => !entry.startsWith("novaclaw.db"))).toEqual([])
    expect(entries(dir.path)).not.toContain("novaclaw.damaged.db")
    const db = new BunSqlite(file, { readonly: true })
    try {
      expect(db.query("SELECT title FROM session WHERE id = 'ses-1'").get()).toEqual({
        title: "the chat the user cares about",
      })
      expect((db.query("SELECT id FROM migration").all() as { id: string }[]).length).toBe(0)
    } finally {
      db.close()
    }
  })

  test("a failed CREATE of the initial schema claims no migration id rather than guessing one", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")
    writeUserDatabase(file, (db) => db.run("CREATE VIEW session AS SELECT 1 AS id"))

    expect(Exit.isFailure(await preFix(file))).toBe(true)

    const { fault, stderr } = await refusalOf(file)
    expect(fault.kind).toBe("migration")
    expect(fault.migration).toBeUndefined()
    expect(stderr).toContain("could not create the tables")
    expect(stderr).not.toContain("migration:")
  })
})

describe("the constructs this fix depends on, pinned against effect@4.0.0-beta.83", () => {
  test("`Effect.catch` does NOT see a defect, and `catchCause` does", async () => {
    const dying = Effect.die(new Error("boom"))
    const viaCatch = await Effect.runPromiseExit(dying.pipe(Effect.catch(() => Effect.succeed("caught"))))
    expect(Exit.isFailure(viaCatch)).toBe(true)
    const viaCatchCause = await Effect.runPromise(dying.pipe(Effect.catchCause(() => Effect.succeed("caught"))))
    expect(viaCatchCause).toBe("caught")
  })

  test("`Effect.ignore` does NOT see a defect either — the same trap, one call away", async () => {
    expect(Exit.isFailure(await Effect.runPromiseExit(Effect.die(new Error("boom")).pipe(Effect.ignore)))).toBe(true)
    expect(Exit.isSuccess(await Effect.runPromiseExit(Effect.die(new Error("boom")).pipe(Effect.ignoreCause)))).toBe(
      true,
    )
  })

  test("the foreign arm really is a DEFECT, so `catch` would have missed it", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.db")
    writeUserDatabase(file, (db) => db.run("CREATE TABLE strangers (id TEXT PRIMARY KEY)"))
    const exit = await preFix(file)
    if (!Exit.isFailure(exit)) throw new Error("the foreign database opened — the poison stopped biting")
    expect(Cause.hasDies(exit.cause)).toBe(true)
    expect(Cause.hasFails(exit.cause)).toBe(false)
  })
})

describe("what the user reads", () => {
  const FILE = "C:\\Users\\someone\\AppData\\Local\\novaclaw\\novaclaw.db"
  const sample = (kind: Database.FaultKind, extra: Partial<Database.Fault> = {}): Database.Fault => {
    const base = { kind, path: FILE, detail: "SQLiteError: something\n    at somewhere", ...extra }
    return { ...base, summary: Database.summaryFor(kind, FILE, base.migration), repair: Database.repairsFor(base) }
  }

  test("every kind names the file, promises nothing was destroyed, and offers a way out", () => {
    for (const kind of Database.faultKinds) {
      const text = Database.report(sample(kind))
      expect(text).toContain("C:/Users/someone/AppData/Local/novaclaw/novaclaw.db")
      expect(text).toContain("Nothing was moved, renamed or deleted")
      expect(text).toContain("What repairs this:")
      expect(Database.repairsFor(sample(kind)).length).toBeGreaterThanOrEqual(2)
      expect(text.split("\n").filter((line) => line.startsWith("[novaclaw]   - ")).length).toBe(
        sample(kind).repair.length,
      )
      expect(text.split("\n").filter((line) => line.includes("at somewhere")).length).toBe(0)
    }
  })

  test("no two kinds share a sentence — a fault described falsely is the failure mode", () => {
    const summaries = Database.faultKinds.map((kind) => Database.report(sample(kind)).split("\n")[0])
    expect(new Set(summaries).size).toBe(Database.faultKinds.length)
  })

  test("🔴 contention is not blamed on this VERSION — `busy` never sends the user to downgrade", () => {
    const busy = Database.repairsFor(sample("busy")).join(" ")
    expect(/install the novaclaw version you were running before/i.test(busy)).toBe(false)
    expect(/downgrade|reinstall/i.test(Database.repairsFor(sample("migration")).join(" "))).toBe(false)
    expect(busy).toContain("Close the other one")
    expect(busy).toContain("do NOT reinstall or downgrade")
    expect(Database.repairsFor(sample("migration")).join(" ")).toContain(
      "Install the NovaClaw version you were running before",
    )
  })

  test("the migration id appears only when there is one", () => {
    expect(Database.report(sample("migration", { migration: "20260127222353_familiar_lady_ursula" }))).toContain(
      "migration: 20260127222353_familiar_lady_ursula",
    )
    expect(Database.report(sample("migration"))).not.toContain("migration:")
  })

  test("no repair on any path tells NovaClaw to move the user's file for them", () => {
    for (const kind of Database.faultKinds)
      for (const line of Database.repairsFor(sample(kind)))
        expect(/novaclaw (will|would) (rename|move|delete)/i.test(line)).toBe(false)
  })
})

describe("one process, one database", () => {
  type Composition = Layer.Layer<Database.Service, never, never>
  const NODE = LayerNode.compile(Database.node) as Composition
  const DEFAULT = Database.defaultLayer as Composition

  const share = <A>(
    use: (get: (layer: Composition) => Effect.Effect<Database.Interface>) => Effect.Effect<A, unknown>,
  ): Promise<A> =>
    Effect.runPromise(
      Effect.gen(function* () {
        const memoMap = yield* Layer.makeMemoMap
        const scope = yield* Scope.make()
        try {
          return yield* use((layer) =>
            Layer.buildWithMemoMap(layer, memoMap, scope).pipe(
              Effect.map((context) => Context.getUnsafe(context, Database.Service)),
            ),
          )
        } finally {
          yield* Scope.close(scope, Exit.void)
        }
      }) as Effect.Effect<A>,
    )

  test("Database.node and Database.defaultLayer resolve to the SAME connection", async () => {
    const [viaNode, viaDefault, viaDefaultAgain] = await share((get) =>
      Effect.gen(function* () {
        const a = yield* get(NODE)
        const b = yield* get(DEFAULT)
        const c = yield* get(DEFAULT)
        return [a, b, c] as const
      }),
    )
    expect(viaNode.db).toBe(viaDefault.db)
    expect(viaDefault.db).toBe(viaDefaultAgain.db)
  })

  test("…and it is one DATABASE, not merely one object — a write through either is visible to both", async () => {
    const seen = await share((get) =>
      Effect.gen(function* () {
        const writer = yield* get(NODE)
        const reader = yield* get(DEFAULT)
        yield* writer.db.run("CREATE TABLE IF NOT EXISTS one_process_one_database (id TEXT PRIMARY KEY)")
        yield* writer.db.run("DELETE FROM one_process_one_database")
        yield* writer.db.run("INSERT INTO one_process_one_database (id) VALUES ('shared')")
        return yield* reader.db
          .all<{ id: string }>(sql`SELECT id FROM one_process_one_database`)
          .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
      }),
    )
    expect(seen).toEqual([{ id: "shared" }])
  })

  test("the guard bites: two memo maps are two databases (negative control)", async () => {
    const separate = await Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make()
        try {
          const first = yield* Layer.buildWithMemoMap(NODE, yield* Layer.makeMemoMap, scope)
          const second = yield* Layer.buildWithMemoMap(DEFAULT, yield* Layer.makeMemoMap, scope)
          const writer = Context.getUnsafe(first, Database.Service)
          const reader = Context.getUnsafe(second, Database.Service)
          yield* writer.db.run("CREATE TABLE IF NOT EXISTS two_memo_maps (id TEXT PRIMARY KEY)")
          const visible = yield* reader.db
            .all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'two_memo_maps'`)
            .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
          return { same: writer.db === reader.db, visible }
        } finally {
          yield* Scope.close(scope, Exit.void)
        }
      }),
    )
    expect(separate.same).toBe(false)
    expect(separate.visible).toEqual([])
  })
})

describe("the module cannot quietly re-arm the killer", () => {
  const SOURCE_PATH = path.join(import.meta.dir, "..", "src", "database", "database.ts")
  const codeOf = (text: string) =>
    text
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("//"))
      .join("\n")
  const CODE = codeOf(fsSync.readFileSync(SOURCE_PATH, "utf8"))

  test("the comment stripper actually strips (negative control)", () => {
    const raw = "// Effect.orDie used to quarantine here\n/* rename( */\nexport const layerFromPath = 1\n"
    expect(codeOf(raw)).not.toContain("orDie")
    expect(codeOf(raw)).not.toContain("quarantine")
    expect(codeOf(raw)).not.toContain("rename(")
    expect(codeOf(raw)).toContain("layerFromPath")
    expect(CODE).toContain("layerFromPath")
  })

  test("no `orDie` survives anywhere in the module", () => {
    expect(CODE).not.toContain("orDie")
  })

  test("the ONLY death is `refuse`, and it is reached through the classifier", () => {
    expect([...CODE.matchAll(/Effect\.die\(/g)]).toHaveLength(1)
    expect(CODE).toContain("Effect.die(new Unusable(")
    expect([...CODE.matchAll(/Layer\.catchCause\(/g)].length).toBeGreaterThanOrEqual(1)
  })

  test("nothing on this path renames, moves, deletes or truncates the file", () => {
    for (const forbidden of ["renameSync", "rename(", "unlink", "rmSync", "copyFile", "truncate", ".damaged"])
      expect(CODE).not.toContain(forbidden)
  })

  test("there is exactly ONE way to get a Database.Service", () => {
    expect([...CODE.matchAll(/Layer\.effect\(Service,/g)]).toHaveLength(2)
    expect(CODE).not.toContain("openUnclassified")
    expect(CODE.match(/export (const|function) layerFromPath/)).not.toBeNull()
  })
})
