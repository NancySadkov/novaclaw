export * as Database from "./database"

import { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { Log } from "@novaclaw/schema/log"
import { sql } from "drizzle-orm"
import { layer as sqliteLayer } from "#sqlite"
import { Cause, Context, Data, Duration, Effect, Layer, Option, Schedule, Semaphore } from "effect"
import { DatabasePath } from "./db-path"
import { DatabaseMigration } from "./migration"
import { migrations } from "./migration.gen"
import { Global } from "../global"
import { NamelessIds } from "../agent/nameless-ids"
import { Scratch } from "../scratch"
import { makeGlobalNode } from "../effect/app-node"
import { displayPath } from "../util/path"

const makeDatabase = EffectDrizzleSqlite.makeWithDefaults()
type DatabaseShape = Effect.Success<typeof makeDatabase>

export interface Interface {
  db: DatabaseShape
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/storage/Database") {}


export type FaultKind =
  | "unreadable"
  /** The file opened but is not a well-formed SQLite image. */
  | "corrupt"
  /** A real SQLite database that is not one of ours — tables, but no `session`. */
  | "foreign"
  /** A structurally valid NovaClaw database whose schema upgrade failed. Our bug, their data. */
  | "migration"
  /**
   * Another process holds this database's write lock. Nothing is wrong with the file, our schema or
   * their data — there are simply two NovaClaws on one database file.
   *
   * 🔴 It is a KIND of its own because the alternative was observed to be a false description with a
   * destructive instruction attached. A concurrency fault reaching `describeMigrationFailure` lands
   * on a structurally valid database with a full `migration` table, so it classified as `migration`
   * and told the user *"this is a fault in this version of NovaClaw … install the version you were
   * running before"* — sending someone to downgrade over a second window they only had to close.
   * Ruling 2: a fault is never described falsely.
   */
  | "busy"
  /** Nothing above matched. Named as unknown rather than guessed — ruling 2. */
  | "unknown"

const FAULT_KIND_SET: Record<FaultKind, true> = {
  unreadable: true,
  corrupt: true,
  foreign: true,
  migration: true,
  busy: true,
  unknown: true,
}
export const faultKinds = Object.keys(FAULT_KIND_SET) as readonly FaultKind[]

export interface Fault {
  readonly kind: FaultKind
  readonly path: string
  readonly summary: string
  readonly repair: readonly string[]
  readonly detail: string
  readonly migration?: string
  readonly tables?: readonly string[]
}

export class Unusable extends Data.TaggedError("DatabaseUnusable")<{
  readonly fault: Fault
  readonly message: string
}> {}

interface Diagnosis {
  readonly kind: FaultKind
  readonly detail: string
  readonly migration?: string
  readonly tables?: readonly string[]
}

class Diagnosed extends Data.TaggedError("DatabaseDiagnosed")<{ readonly diagnosis: Diagnosis }> {}

const CORRUPT =
  /file is not a database|not a database file|disk image is malformed|file is encrypted|SQLITE_NOTADB|SQLITE_CORRUPT/i
const UNREADABLE =
  /unable to open database file|SQLITE_CANTOPEN|EACCES|EPERM|EROFS|ENOENT|ENOTDIR|EISDIR|readonly database|SQLITE_READONLY|disk I\/O error|SQLITE_IOERR/i
const CONTENDED = /SQLITE_BUSY|database is locked|database table is locked|\bEBUSY\b/i

export const repairsFor = (fault: Omit<Fault, "repair" | "summary">): readonly string[] => {
  switch (fault.kind) {
    case "unreadable":
      return [
        "Close any other NovaClaw that may be using this file, then start it again.",
        `Check that your account can read and write ${displayPath(fault.path)} and the folder it is in.`,
        "Point NovaClaw somewhere else with --home <dir> (or NOVACLAW_HOME), or NOVACLAW_DB=<file>.",
      ]
    case "corrupt":
      return [
        "Restore this file from a backup if you have one — it was NOT modified, moved or deleted.",
        `If you have no backup, move ${displayPath(fault.path)} aside yourself and start NovaClaw again; it will create a new, empty database. Doing that loses the chats and settings in the old file, which is why NovaClaw will not do it for you.`,
        "Point NovaClaw somewhere else with --home <dir> (or NOVACLAW_HOME) to keep this file untouched.",
      ]
    case "foreign":
      return [
        `${displayPath(fault.path)} is a database, but not one of NovaClaw's. Nothing was changed.`,
        "If this file is yours, move it somewhere else — NovaClaw will create its own database here.",
        "If NovaClaw is pointed at the wrong place, fix --home <dir> (or NOVACLAW_HOME / NOVACLAW_DB).",
      ]
    case "migration":
      return [
        "This is a fault in this version of NovaClaw, not in your data. Your database was NOT modified — every schema step runs in its own transaction, so it is still exactly as the last working version left it.",
        "Install the NovaClaw version you were running before; it will open this database as it always did.",
        `Report this with the line above${fault.migration === undefined ? "" : `, including migration ${fault.migration}`}.`,
      ]
    case "busy":
      return [
        `Another program is holding ${displayPath(fault.path)} — almost always a second NovaClaw. Close the other one (a desktop window, a "novaclaw serve", or a command still running in a terminal) and start this one again.`,
        "Nothing is wrong with your data or with this version, so do NOT reinstall or downgrade; two NovaClaws on one database file is the whole cause.",
        "To run two at once, give this one its own database: --home <dir> (or NOVACLAW_HOME), or NOVACLAW_DB=<file>.",
      ]
    case "unknown":
      return [
        `NovaClaw could not tell what is wrong with ${displayPath(fault.path)}, and stopped rather than guess. It was NOT modified.`,
        "The `detail` line above is the raw fault — report it.",
        "Point NovaClaw somewhere else with --home <dir> (or NOVACLAW_HOME) to keep this file untouched.",
      ]
  }
}

export const summaryFor = (kind: FaultKind, file: string, migration?: string): string => {
  switch (kind) {
    case "unreadable":
      return `NovaClaw could not open its database file (${displayPath(file)}).`
    case "corrupt":
      return `NovaClaw's database file is damaged and could not be read (${displayPath(file)}).`
    case "foreign":
      return `The file at ${displayPath(file)} is a database, but it is not NovaClaw's.`
    case "migration":
      return migration === undefined
        ? `NovaClaw could not create the tables in its database (${displayPath(file)}).`
        : `NovaClaw could not upgrade its database to this version (${displayPath(file)}); it stopped at migration ${migration}.`
    case "busy":
      return `Another NovaClaw is already using this database file (${displayPath(file)}).`
    case "unknown":
      return `NovaClaw could not use its database file (${displayPath(file)}).`
  }
}

const faultOf = (
  kind: FaultKind,
  file: string,
  detail: string,
  extra: { readonly migration?: string; readonly tables?: readonly string[] } = {},
): Fault => {
  const partial = { kind, path: file, detail, ...extra }
  return { ...partial, summary: summaryFor(kind, file, extra.migration), repair: repairsFor(partial) }
}

export const classifyOpenFailure = (file: string, cause: Cause.Cause<unknown>): Fault => {
  const detail = Cause.pretty(cause)
  if (CORRUPT.test(detail)) return faultOf("corrupt", file, detail)
  if (CONTENDED.test(detail)) return faultOf("busy", file, detail)
  if (UNREADABLE.test(detail)) return faultOf("unreadable", file, detail)
  return faultOf("unknown", file, detail)
}

const describeMigrationFailure = (db: DatabaseShape, cause: Cause.Cause<unknown>): Effect.Effect<Diagnosis> =>
  Effect.gen(function* () {
    const detail = Cause.pretty(cause)

    if (CONTENDED.test(detail)) return { kind: "busy", detail }

    const tables = yield* db
      .all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
      .pipe(Effect.catchCause(() => Effect.succeed(undefined)))

    if (tables === undefined) return { kind: "unknown", detail }

    const names = tables.map((table) => table.name)
    if (names.length > 0 && !names.includes("session")) return { kind: "foreign", detail, tables: names.slice().sort() }

    if (!names.includes("migration")) return { kind: "migration", detail }

    const completed = yield* db
      .all<{ id: string }>(sql`SELECT id FROM ${sql.identifier("migration")}`)
      .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
    if (completed === undefined) return { kind: "migration", detail }

    const done = new Set(completed.map((row) => row.id))
    const pending = migrations.find((migration) => !done.has(migration.id))
    return pending === undefined ? { kind: "migration", detail } : { kind: "migration", detail, migration: pending.id }
  })

export const report = (fault: Fault): string => {
  const lines = [
    `[novaclaw] ${fault.summary}`,
    `[novaclaw] NovaClaw stopped instead of starting up without it — an instance that looks healthy on a`,
    `[novaclaw] database it cannot use would write into a broken store.`,
    `[novaclaw]`,
    `[novaclaw]   database: ${displayPath(fault.path)}`,
    `[novaclaw]   fault:    ${fault.kind}`,
    ...(fault.migration === undefined ? [] : [`[novaclaw]   migration: ${fault.migration}`]),
    ...(fault.tables === undefined ? [] : [`[novaclaw]   tables:   ${fault.tables.join(", ")}`]),
    `[novaclaw]`,
    `[novaclaw] Nothing was moved, renamed or deleted. Your data is exactly where it was.`,
    `[novaclaw]`,
    `[novaclaw] What repairs this:`,
    ...fault.repair.map((line) => `[novaclaw]   - ${line}`),
    `[novaclaw]`,
    `[novaclaw] detail: ${fault.detail.split("\n")[0] ?? ""}`,
  ]
  return lines.join("\n") + "\n"
}

const refuse = (fault: Fault): Effect.Effect<never> =>
  Effect.gen(function* () {
    yield* Log.event("instance.database.refused", {
      "instance.database": fault.path,
      "instance.database.kind": fault.kind,
      "instance.database.migration": fault.migration ?? "none",
      "instance.cause": fault.detail,
    })
    yield* Effect.sync(() => process.stderr.write(report(fault)))
    return yield* Effect.die(new Unusable({ fault, message: fault.summary }))
  })

const initializing = Semaphore.makeUnsafe(1)

const build = Effect.gen(function* () {
  const db = yield* makeDatabase

  yield* db.run("PRAGMA journal_mode = WAL")
  yield* db.run("PRAGMA synchronous = NORMAL")
  yield* db.run("PRAGMA busy_timeout = 0")
  yield* db.run("PRAGMA cache_size = -64000")
  yield* db.run("PRAGMA foreign_keys = ON")
  yield* db.run("PRAGMA wal_checkpoint(PASSIVE)")
  yield* initializing.withPermit(
    Effect.gen(function* () {
      yield* DatabaseMigration.apply(db).pipe(
        Effect.catchCause((cause) =>
          Effect.flatMap(describeMigrationFailure(db, cause), (diagnosis) => Effect.fail(new Diagnosed({ diagnosis }))),
        ),
      )
      yield* NamelessIds.apply(db, { dataDirectory: () => Global.Path.data, scratchRoot: () => Scratch.root() })
    }),
  )

  return { db }
})

const serviceLayer = Layer.effect(Service, build)

const faultFrom = (filename: string, cause: Cause.Cause<unknown>): Fault => {
  const found = Cause.findErrorOption(cause)
  if (Option.isSome(found) && found.value instanceof Diagnosed) {
    const { kind, detail, migration, tables } = found.value.diagnosis
    return faultOf(kind, filename, detail, { migration, tables })
  }
  return classifyOpenFailure(filename, cause)
}

export function layerFromPath(filename: string) {
  return serviceLayer.pipe(
    Layer.provide(sqliteLayer({ filename })),
    Layer.catchCause((cause) => Layer.effect(Service, refuse(faultFrom(filename, cause)))),
  )
}

export const path = DatabasePath.path

export const defaultLayer = Layer.unwrap(
  Effect.gen(function* () {
    return layerFromPath(path())
  }),
).pipe(Layer.provide(Global.defaultLayer))

export const node = makeGlobalNode({
  service: Service,
  layer: Layer.unwrap(Effect.sync(() => layerFromPath(path()))),
  deps: [],
})

export const maintenanceLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const { db } = yield* Service
    const checkpoint = db.run("PRAGMA wal_checkpoint(TRUNCATE)").pipe(Effect.catchCause(() => Effect.void))
    yield* checkpoint.pipe(Effect.repeat(Schedule.spaced(Duration.hours(1))), Effect.forkScoped)
  }),
)

export const maintenanceNode = makeGlobalNode({ name: "database-maintenance", layer: maintenanceLayer, deps: [node] })
