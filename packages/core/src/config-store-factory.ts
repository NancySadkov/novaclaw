export * as ConfigStoreFactory from "./config-store-factory"

import { eq } from "drizzle-orm"
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core"
import { Cause, Effect, Exit, Schema, SchemaIssue } from "effect"
import { Log } from "@novaclaw/schema/log"
import type { Database } from "./database/database"
import * as InstancePath from "./database/instance-path"


type Db = Database.Interface["db"]

type Row = Record<string, unknown>

export interface RowStore {
  readonly selectAll: () => Effect.Effect<Row[]>
  readonly selectOne: (key: string) => Effect.Effect<Row | undefined>
  readonly upsert: (values: Row, set?: Row) => Effect.Effect<void>
  readonly deleteOne: (key: string) => Effect.Effect<void>
  readonly isEmpty: () => Effect.Effect<boolean>
}

const rowsOf = (query: unknown) => query as Effect.Effect<Row[], unknown>
const rowOf = (query: unknown) => query as Effect.Effect<Row | undefined, unknown>
const ranOf = (query: unknown) => (query as Effect.Effect<unknown, unknown>).pipe(Effect.orDie, Effect.asVoid)

export const makeRowStore = (db: Db, table: SQLiteTable, keyColumn: SQLiteColumn): RowStore => ({
  selectAll: () => rowsOf(db.select().from(table).all()).pipe(Effect.orDie),
  selectOne: (key) => rowOf(db.select().from(table).where(eq(keyColumn, key)).get()).pipe(Effect.orDie),
  upsert: (values, set) => {
    const insert = db.insert(table).values(values as never)
    return ranOf(
      set === undefined
        ? insert.onConflictDoNothing().run()
        : insert.onConflictDoUpdate({ target: keyColumn, set: set as never }).run(),
    )
  },
  deleteOne: (key) => ranOf(db.delete(table).where(eq(keyColumn, key)).run()),
  isEmpty: () =>
    rowOf(db.select().from(table).get())
      .pipe(Effect.orDie)
      .pipe(Effect.map((row) => row === undefined)),
})

export function decodeFailureReason(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause)
  if (Schema.isSchemaError(error)) {
    const messages = SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues.map((issue) => issue.message)
    if (messages.length > 0) return messages.join("; ")
  }
  return String(error)
}

export interface LayeredReport {
  readonly kind: string
  readonly table: string
}

export const warnUnreadable = (reported: Set<string>, skipped: readonly string[], report: LayeredReport) =>
  Effect.suspend(() => {
    const fresh = skipped.filter((line) => !reported.has(line))
    if (fresh.length === 0) return Effect.void
    for (const line of fresh) reported.add(line)
    return Log.event("config.store.read.degraded", {
      "config.kind": report.kind,
      "config.table": report.table,
      "config.invalid": fresh.length,
      "config.rows": fresh.map((line) => `  - ${line}`).join("\n"),
    })
  })

export interface LayeredStore<Item> {
  readonly all: () => Effect.Effect<Record<string, Item[]>>
  readonly setLayers: (name: string, layers: readonly Item[]) => Effect.Effect<void>
  readonly remove: (name: string) => Effect.Effect<void>
  readonly isEmpty: () => Effect.Effect<boolean>
}

export interface LayeredSpec<Item> {
  readonly db: Db
  readonly table: SQLiteTable
  readonly keyColumn: SQLiteColumn
  readonly keyName: string
  readonly decode: (value: unknown) => Exit.Exit<readonly Item[], unknown>
  readonly report: LayeredReport
}

export const makeLayeredStore = <Item>(spec: LayeredSpec<Item>): LayeredStore<Item> => {
  const rows = makeRowStore(spec.db, spec.table, spec.keyColumn)
  const reported = new Set<string>()
  return {
    all: () =>
      Effect.gen(function* () {
        const result: Record<string, Item[]> = {}
        const skipped: string[] = []
        for (const row of yield* rows.selectAll()) {
          const name = row[spec.keyName] as string
          const decoded = spec.decode(InstancePath.mapValues(row.layers, InstancePath.resolve))
          if (Exit.isSuccess(decoded)) {
            result[name] = [...decoded.value]
            continue
          }
          skipped.push(`${name}: ${decodeFailureReason(decoded.cause)}`)
        }
        if (skipped.length > 0) yield* warnUnreadable(reported, skipped, spec.report)
        return result
      }),
    setLayers: (name, layers) => {
      const stored = InstancePath.mapValues(layers, InstancePath.store, InstancePath.preserveProjectDirectory)
      return rows.upsert({ [spec.keyName]: name, layers: stored }, { layers: stored })
    },
    remove: (name) => rows.deleteOne(name),
    isEmpty: () => rows.isEmpty(),
  }
}

export interface KeyValueStore<Value> {
  readonly all: () => Effect.Effect<Record<string, Value>>
  readonly get: (key: string) => Effect.Effect<Value | undefined>
  readonly set: (key: string, value: Value) => Effect.Effect<void>
  readonly update: (key: string, change: (current: Value | undefined) => Value) => Effect.Effect<void>
  readonly setIfAbsent: (key: string, value: Value) => Effect.Effect<void>
  readonly remove: (key: string) => Effect.Effect<void>
  readonly isEmpty: () => Effect.Effect<boolean>
}

export const makeKeyValueStore = <Value = unknown>(spec: {
  readonly db: Db
  readonly table: SQLiteTable
  readonly keyColumn: SQLiteColumn
}): KeyValueStore<Value> => {
  const rows = makeRowStore(spec.db, spec.table, spec.keyColumn)
  const put = (key: string, value: Value) => {
    const stored = InstancePath.mapValues(value, InstancePath.store)
    return rows.upsert({ key, value: stored }, { value: stored })
  }
  const readModifyWrite = (key: string, change: (row: Row | undefined) => Value | undefined) =>
    spec.db
      .transaction(
        () =>
          Effect.gen(function* () {
            const next = change(yield* rows.selectOne(key))
            if (next !== undefined) yield* put(key, next)
          }),
        { behavior: "immediate" },
      )
      .pipe(Effect.orDie)
  return {
    all: () =>
      Effect.gen(function* () {
        const result: Record<string, Value> = {}
        for (const row of yield* rows.selectAll()) result[row.key as string] = InstancePath.mapValues(row.value, InstancePath.resolve) as Value
        return result
      }),
    get: (key) => rows.selectOne(key).pipe(Effect.map((row) => row === undefined ? undefined : InstancePath.mapValues(row.value, InstancePath.resolve) as Value)),
    set: put,
    update: (key, change) =>
      readModifyWrite(key, (row) => change(row === undefined ? undefined : InstancePath.mapValues(row.value, InstancePath.resolve) as Value)),
    setIfAbsent: (key, value) => readModifyWrite(key, (row) => (row === undefined ? value : undefined)),
    remove: (key) => rows.deleteOne(key),
    isEmpty: () => rows.isEmpty(),
  }
}
