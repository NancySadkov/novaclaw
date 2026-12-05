export * as DbRegistryTool from "./db-registry"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { DbRegistryView } from "../db-registry-view"
import { Database } from "../database/database"
import { DbRegistry } from "../db-registry"
import { makeLocationNode } from "../effect/app-node"
import { Access } from "../access"
import { SessionOrigin } from "../session/origin"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "registry"

export const DEFAULT_LIMIT = 50
export const MAX_LIMIT = 500
export const MAX_CELL_CHARS = 300

export const FOREIGN_LABEL = "stored rows, which may contain other programs' and other people's text"

const TablesOp = Schema.Struct({ op: Schema.Literal("tables") })

const RowsOp = Schema.Struct({
  op: Schema.Literal("rows"),
  table: Schema.String.annotate({ description: "Name from tables op" }),
  limit: Schema.optional(Schema.Finite).annotate({ description: `Default ${DEFAULT_LIMIT}` }),
  offset: Schema.optional(Schema.Finite).annotate({ description: "Rows to skip" }),
})

const InsertOp = Schema.Struct({
  op: Schema.Literal("insert"),
  table: Schema.String,
  values: Schema.Record(Schema.String, Schema.Unknown).annotate({
    description: "Column → value; unknown columns dropped",
  }),
})

const UpdateOp = Schema.Struct({
  op: Schema.Literal("update"),
  table: Schema.String,
  rowid: Schema.Finite.annotate({ description: "rowid from rows op" }),
  values: Schema.Record(Schema.String, Schema.Unknown),
})

const DeleteOp = Schema.Struct({
  op: Schema.Literal("delete"),
  table: Schema.String,
  rowid: Schema.Finite,
})

export const Input = Schema.Union([TablesOp, RowsOp, InsertOp, UpdateOp, DeleteOp])

export const Output = Schema.Struct({ ok: Schema.Boolean, message: Schema.String })
export type Output = typeof Output.Type

export const description = [
  "Browse/edit this instance's SQLite database (Developer Registry app surface), for state no other tool reaches, after log shows what is wrong.",
  "Ops: tables (row counts; start here); rows {table,limit?,offset?} (page, each row with rowid for writes);",
  "insert {table,values}; update {table,rowid,values}; delete {table,rowid}.",
  "Config tables read-only: use configure. Migration journal read-only.",
  "Credentials come back redacted as placeholders, unusable.",
  "Writes need full access: read first, write once",
].join("\n")

const cell = (value: unknown): string => {
  if (value === null) return "NULL"
  if (value === undefined) return ""
  const text = typeof value === "string" ? value : JSON.stringify(value)
  return text.length <= MAX_CELL_CHARS ? text : `${text.slice(0, MAX_CELL_CHARS)}…`
}

export const formatPage = (page: DbRegistry.TablePage, offset: number): string => {
  const header =
    `${page.table}: ${page.rowCount} row${page.rowCount === 1 ? "" : "s"} total, showing ` +
    `${page.rows.length} from offset ${offset}\ncolumns: ${page.columns.join(", ")}`
  if (page.rows.length === 0) return header
  const body = page.rows
    .map(
      (row) =>
        `rowid=${row.rowid}  ` + page.columns.map((column) => `${column}=${cell(row.values[column])}`).join("  "),
    )
    .join("\n")
  return `${header}\n${SessionOrigin.externalContentFrame(FOREIGN_LABEL)}${body}`
}

const clamp = (value: number | undefined, fallback: number, max: number) => {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(1, Math.min(max, Math.floor(value)))
}

export const run = Effect.fn("DbRegistryTool.run")(function* (input: typeof Input.Type) {
  switch (input.op) {
    case "tables": {
      const tables = yield* DbRegistry.tables()
      return {
        ok: true,
        message: [
          `${tables.length} table${tables.length === 1 ? "" : "s"}:`,
          ...tables.map((table) => `${String(table.rowCount).padStart(8)}  ${table.name}`),
        ].join("\n"),
      }
    }
    case "rows": {
      const offset = Math.max(0, Math.floor(input.offset ?? 0))
      if (DbRegistry.configBackedTables().has(input.table) && !DbRegistryView.configRoutes().has(input.table))
        return yield* new DbRegistry.RegistryError({
          message:
            `"${input.table}" holds configuration and this tool has no redaction route for it, so it ` +
            `will not read it back. Use \`configure\` — {"op":"read"} shows what this instance stores, ` +
            `with credentials redacted.`,
        })
      const page = yield* DbRegistry.rows({
        reader: "agent",
        table: input.table,
        limit: clamp(input.limit, DEFAULT_LIMIT, MAX_LIMIT),
        offset,
      })
      return { ok: true, message: formatPage(DbRegistryView.redactPage(page), offset) }
    }
    case "insert": {
      yield* DbRegistry.insertRow({ table: input.table, values: input.values, writer: "agent" })
      return { ok: true, message: `Inserted one row into ${input.table}.` }
    }
    case "update": {
      yield* DbRegistry.updateRow({
        table: input.table,
        rowid: input.rowid,
        values: input.values,
        writer: "agent",
      })
      return { ok: true, message: `Updated rowid ${input.rowid} in ${input.table}.` }
    }
    case "delete": {
      yield* DbRegistry.deleteRow({ table: input.table, rowid: input.rowid, writer: "agent" })
      return { ok: true, message: `Deleted rowid ${input.rowid} from ${input.table}. Foreign keys cascaded.` }
    }
  }
})


export const writeGate = (input: typeof Input.Type): string | undefined => {
  if (input.op === "tables" || input.op === "rows") return undefined
  if (DbRegistry.configBackedTables().has(input.table)) return undefined
  return input.table
}

export const metadata = { description, input: Input, output: Output } as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const access = yield* Access.Service
    const database = yield* Database.Service
    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toModelOutput: ({ output }) => [{ type: "text", text: output.message }],
            execute: (input, context) =>
              Effect.gen(function* () {
                const table = writeGate(input)
                if (table !== undefined)
                  yield* access.check({
                    sessionID: context.sessionID,
                    agent: context.agent,
                    need: "privileged",
                    subjects: [`a ${input.op} on the ${table} table`],
                  })
                return yield* run(input)
              }).pipe(
                Effect.provideService(Database.Service, database),
                Effect.catchTag("DbRegistry.RegistryError", (error) => new ToolFailure({ message: error.message })),
                Effect.mapError(Tool.absorb("Unable to reach the instance database")),
              ),
          }),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/db-registry",
  layer,
  deps: [ToolRegistry.node, Database.node, Access.node],
})
