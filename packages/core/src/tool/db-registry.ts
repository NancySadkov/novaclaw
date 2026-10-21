export * as DbRegistryTool from "./db-registry"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { DbRegistryView } from "../db-registry-view"
import { Database } from "../database/database"
import { DbRegistry } from "../db-registry"
import { makeLocationNode } from "../effect/app-node"
import { PermissionV2 } from "../permission"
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
  table: Schema.String.annotate({ description: "Table name, exactly as {op:'tables'} reports it" }),
  limit: Schema.optional(Schema.Finite).annotate({ description: `Rows to return (default ${DEFAULT_LIMIT})` }),
  offset: Schema.optional(Schema.Finite).annotate({ description: "Rows to skip, for paging" }),
})

const InsertOp = Schema.Struct({
  op: Schema.Literal("insert"),
  table: Schema.String,
  values: Schema.Record(Schema.String, Schema.Unknown).annotate({
    description: "Column → value. Unknown columns are dropped, never interpolated.",
  }),
})

const UpdateOp = Schema.Struct({
  op: Schema.Literal("update"),
  table: Schema.String,
  rowid: Schema.Finite.annotate({ description: "The `rowid` {op:'rows'} returned for this row" }),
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
  "Browse and edit THIS instance's SQLite database directly — the same surface the Developer-mode",
  "Registry app gives a person. Use it to inspect or repair state that lives only in the database and",
  "has no other tool, after you have established from the log what is actually wrong.",
  "Ops: {op:'tables'} — every table with its row count (start here);",
  "{op:'rows',table,limit?,offset?} — a page of rows, each with the `rowid` the write ops take;",
  "{op:'insert',table,values} · {op:'update',table,rowid,values} · {op:'delete',table,rowid}.",
  "Configuration tables are read-only here — change settings with `configure`, which applies their",
  "permission rules. The permission kernel's own tables (`permission`, `session_auto_grant`) are",
  "read-only too: if you need an action you do not have, ask for it in your reply. The",
  "schema-migration journal is read-only to everyone.",
  "Stored credentials come back redacted — passwords, API tokens, peer tokens and signing keys are",
  "replaced with a placeholder, so a value you read here is never one you can use.",
  "Browsing is free; each insert/update/delete spends the `registry_write` permission for the one",
  "table it names, so read first and write once.",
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


export const WRITE_ACTION = "registry_write"

export const writeGate = (input: typeof Input.Type): string | undefined => {
  if (input.op === "tables" || input.op === "rows") return undefined
  if (DbRegistry.permissionKernelTables().has(input.table)) return undefined
  if (DbRegistry.configBackedTables().has(input.table)) return undefined
  return input.table
}

export const metadata = { description, input: Input, output: Output } as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const permission = yield* PermissionV2.Service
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
                  yield* permission.assert({
                    action: WRITE_ACTION,
                    resources: [table],
                    save: [table],
                    metadata: { op: input.op, table },
                    sessionID: context.sessionID,
                    agent: context.agent,
                    source: {
                      type: "tool" as const,
                      messageID: context.assistantMessageID,
                      callID: context.toolCallID,
                    },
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
  deps: [ToolRegistry.node, Database.node, PermissionV2.node],
})
