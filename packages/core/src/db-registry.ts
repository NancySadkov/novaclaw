export * as DbRegistry from "./db-registry"

import { sql } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { Database } from "./database/database"


export class TableSummary extends Schema.Class<TableSummary>("DbRegistry.TableSummary")({
  name: Schema.String,
  rowCount: Schema.Finite,
}) {}

export class TableRow extends Schema.Class<TableRow>("DbRegistry.TableRow")({
  rowid: Schema.Finite,
  values: Schema.Record(Schema.String, Schema.Unknown),
}) {}

export class TablePage extends Schema.Class<TablePage>("DbRegistry.TablePage")({
  table: Schema.String,
  columns: Schema.Array(Schema.String),
  rowCount: Schema.Finite,
  rows: Schema.Array(TableRow),
}) {}

export class RegistryError extends Schema.TaggedErrorClass<RegistryError>()("DbRegistry.RegistryError", {
  message: Schema.String,
}) {}

const tableNames = Effect.gen(function* () {
  const { db } = yield* Database.Service
  const rows = (yield* db
    .all(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .pipe(Effect.orDie)) as { name: string }[]
  return rows.map((row) => row.name)
})

const assertTable = (table: string) =>
  Effect.gen(function* () {
    const names = yield* tableNames
    if (!names.includes(table)) return yield* new RegistryError({ message: `Unknown table: ${table}` })
    return table
  })

const READ_ONLY_TABLES: ReadonlySet<string> = new Set(["migration"])

const CONFIG_BACKED_TABLES: ReadonlySet<string> = new Set([
  "runtime_setting",
  "catalog_provider",
  "catalog_setting",
  "agent_config",
  "agent_setting",
  "command_config",
  "reference_config",
])

const PERMISSION_KERNEL_TABLES: ReadonlySet<string> = new Set(["session_auto_grant"])

export const permissionKernelTables = (): ReadonlySet<string> => PERMISSION_KERNEL_TABLES

export type Writer = "developer" | "agent"

const assertWritable = (table: string, writer: Writer = "developer") =>
  Effect.gen(function* () {
    const name = yield* assertTable(table)
    if (READ_ONLY_TABLES.has(name))
      return yield* new RegistryError({
        message:
          `"${name}" is read-only: it is the schema-migration journal, and writing to it replays or ` +
          `skips a migration on the next boot, which can leave this instance unable to start. ` +
          `Browsing it is fine.`,
      })
    if (writer === "agent" && PERMISSION_KERNEL_TABLES.has(name))
      return yield* new RegistryError({
        message:
          `"${name}" is the permission kernel's own state — the saved grants the evaluator reads and ` +
          `the Auto-mode ceiling — so no agent may write it. A row here decides the answer to every ` +
          `later permission question, including the one that would have asked about this write, which ` +
          `is why this is a refusal and not a consent card. If you need an action you do not have, ` +
          `say so in your reply and let the user grant it. Browsing it is fine.`,
      })
    if (writer === "agent" && CONFIG_BACKED_TABLES.has(name))
      return yield* new RegistryError({
        message:
          `"${name}" holds configuration, so change it with the \`configure\` tool instead. Writing ` +
          `the row directly would skip the per-setting permission classification that \`configure\` ` +
          `enforces, which is the only thing standing between a model and a privileged setting. ` +
          `Browsing it is fine.`,
      })
    return name
  })

export const configBackedTables = (): ReadonlySet<string> => CONFIG_BACKED_TABLES

const tableColumns = (table: string) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const rows = (yield* db.all(sql`SELECT name FROM pragma_table_info(${table}) ORDER BY cid`).pipe(Effect.orDie)) as {
      name: string
    }[]
    return rows.map((row) => row.name)
  })

export const tables = Effect.fn("DbRegistry.tables")(function* () {
  const { db } = yield* Database.Service
  const result: TableSummary[] = []
  for (const name of yield* tableNames) {
    const count = (yield* db
      .get(sql`SELECT count(*) AS count FROM ${sql.identifier(name)}`)
      .pipe(Effect.catchCause(() => Effect.succeed(undefined)))) as { count: number } | undefined
    result.push(TableSummary.make({ name, rowCount: count?.count ?? 0 }))
  }
  return result
})

export const rows = Effect.fn("DbRegistry.rows")(function* (input: { table: string; limit?: number; offset?: number }) {
  const { db } = yield* Database.Service
  const table = yield* assertTable(input.table)
  const columns = yield* tableColumns(table)
  const limit = Math.max(1, Math.min(input.limit ?? 100, 500))
  const offset = Math.max(0, input.offset ?? 0)
  const count = (yield* db.get(sql`SELECT count(*) AS count FROM ${sql.identifier(table)}`).pipe(Effect.orDie)) as
    | { count: number }
    | undefined
  const raw = (yield* db
    .all(sql`SELECT rowid AS __rowid__, * FROM ${sql.identifier(table)} ORDER BY rowid LIMIT ${limit} OFFSET ${offset}`)
    .pipe(Effect.orDie)) as Record<string, unknown>[]
  return TablePage.make({
    table,
    columns,
    rowCount: count?.count ?? 0,
    rows: raw.map((row) => {
      const { __rowid__, ...values } = row
      return TableRow.make({ rowid: Number(__rowid__), values })
    }),
  })
})

export const updateRow = Effect.fn("DbRegistry.updateRow")(function* (input: {
  table: string
  rowid: number
  values: Record<string, unknown>
  writer?: Writer
}) {
  const { db } = yield* Database.Service
  const table = yield* assertWritable(input.table, input.writer)
  const columns = yield* tableColumns(table)
  const entries = Object.entries(input.values).filter(([column]) => columns.includes(column))
  if (entries.length === 0) return yield* new RegistryError({ message: "No editable columns in the payload" })
  const assignments = entries.map(
    ([column, value]) => sql`${sql.identifier(column)} = ${value as string | number | null}`,
  )
  yield* db
    .run(sql`UPDATE ${sql.identifier(table)} SET ${sql.join(assignments, sql`, `)} WHERE rowid = ${input.rowid}`)
    .pipe(Effect.orDie)
})

export const insertRow = Effect.fn("DbRegistry.insertRow")(function* (input: {
  table: string
  values: Record<string, unknown>
  writer?: Writer
}) {
  const { db } = yield* Database.Service
  const table = yield* assertWritable(input.table, input.writer)
  const columns = yield* tableColumns(table)
  const entries = Object.entries(input.values).filter(([column]) => columns.includes(column))
  if (entries.length === 0) return yield* new RegistryError({ message: "No known columns in the payload" })
  const names = entries.map(([column]) => sql.identifier(column))
  const values = entries.map(([, value]) => sql`${value as string | number | null}`)
  yield* db
    .run(sql`INSERT INTO ${sql.identifier(table)} (${sql.join(names, sql`, `)}) VALUES (${sql.join(values, sql`, `)})`)
    .pipe(
      Effect.catch(
        (cause) =>
          new RegistryError({ message: `Insert failed: ${String((cause as { message?: string })?.message ?? cause)}` }),
      ),
    )
})

export const deleteRow = Effect.fn("DbRegistry.deleteRow")(function* (input: {
  table: string
  rowid: number
  writer?: Writer
}) {
  const { db } = yield* Database.Service
  const table = yield* assertWritable(input.table, input.writer)
  yield* db.run(sql`DELETE FROM ${sql.identifier(table)} WHERE rowid = ${input.rowid}`).pipe(Effect.orDie)
})
