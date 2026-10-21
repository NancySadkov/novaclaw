import { DbRegistryView } from "@novaclaw/core/db-registry-view"
import { describe, expect } from "bun:test"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import { ConfigProjection } from "@novaclaw/core/config-projection"
import { Database } from "@novaclaw/core/database/database"
import { DbRegistry } from "@novaclaw/core/db-registry"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { DbRegistryTool } from "@novaclaw/core/tool/db-registry"
import { testEffect } from "./lib/effect"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, SettingsConfigStore.node])))

const SERVER_PASSWORD = "s3cr3t-incoming-token"
const PEER_TOKEN = "PEER-TOKEN-account-equivalent"
const CREDENTIAL_VALUE = "cred-plaintext-value-do-not-leak"
const IDENTITY_SECRET = "ident-secret-signing-key"
const PROVIDER_HEADER = "Bearer prov-authorization-secret"

const stamps = { time_created: 1, time_updated: 1 }

const message = (input: Parameters<typeof DbRegistryTool.run>[0]) =>
  DbRegistryTool.run(input).pipe(Effect.map((output) => output.message))

describe("registry tool: the permission kernel is not writable by an agent", () => {
  it.effect("refuses insert/update/delete on `session_auto_grant`, and writes nothing", () =>
    Effect.gen(function* () {
      const before = yield* DbRegistry.rows({ table: "session_auto_grant", limit: 500 })
      expect(before.rowCount).toBe(0)

      const refusals = {
        insert: message({
          op: "insert",
          table: "session_auto_grant",
          values: { session_id: "ses_forged", mode: "yolo", justification: "agent-authored", at: 1 },
        }),
        update: message({ op: "update", table: "session_auto_grant", rowid: 1, values: { mode: "yolo" } }),
        delete: message({ op: "delete", table: "session_auto_grant", rowid: 1 }),
      }
      for (const [what, attempt] of Object.entries(refusals)) {
        const error = yield* attempt.pipe(Effect.flip)
        expect(`${what}:${error._tag}`).toBe(`${what}:DbRegistry.RegistryError`)
        expect(`${what}:${error.message.includes("permission kernel")}`).toBe(`${what}:true`)
      }

      expect((yield* DbRegistry.rows({ table: "session_auto_grant", limit: 500 })).rowCount).toBe(0)

      yield* message({ op: "insert", table: "data_migration", values: { name: "kernel-probe", time_completed: 1 } })
      expect((yield* DbRegistry.rows({ table: "data_migration" })).rowCount).toBe(1)
    }),
  )

  it.effect("the kernel set names tables that exist, and does not name the dropped tables", () =>
    Effect.gen(function* () {
      const existing = new Set((yield* DbRegistry.tables()).map((table) => table.name))
      const declared = DbRegistry.permissionKernelTables()
      for (const table of declared) expect(`${table}:${existing.has(table)}`).toBe(`${table}:true`)
      expect([...declared].sort()).toEqual(["session_auto_grant"])
      expect(existing.has("permission_pending")).toBe(false)
      expect(existing.has("permission")).toBe(false)
      for (const table of declared) expect(DbRegistry.configBackedTables().has(table)).toBe(false)
    }),
  )
})

describe("registry tool: a read never hands the model a stored credential", () => {
  it.effect("redacts `runtime_setting` — server password and peer tokens — and keeps the rest", () =>
    Effect.gen(function* () {
      const store = yield* SettingsConfigStore.Service
      yield* store.set("server", { port: 4096, hostname: "127.0.0.1", password: SERVER_PASSWORD })
      yield* store.set("instances", [{ name: "spark", url: "http://127.0.0.1:4097", token: PEER_TOKEN }])
      yield* store.set("username", "nancy")

      const raw = yield* DbRegistry.rows({ table: "runtime_setting", limit: 500 })
      expect(JSON.stringify(raw.rows)).toContain(SERVER_PASSWORD)
      expect(JSON.stringify(raw.rows)).toContain(PEER_TOKEN)

      const text = yield* message({ op: "rows", table: "runtime_setting", limit: 500 })
      expect(text).not.toContain(SERVER_PASSWORD)
      expect(text).not.toContain(PEER_TOKEN)
      expect(text).toContain(ConfigProjection.REDACTED)
      expect(text).toContain("4096")
      expect(text).toContain("127.0.0.1:4097")
      expect(text).toContain("nancy")
    }),
  )

  it.effect("redacts the column-secret class: credential, instance_identity, catalog_provider", () =>
    Effect.gen(function* () {
      yield* DbRegistry.insertRow({
        table: "credential",
        values: { id: "cred_probe", label: "probe-label", value: CREDENTIAL_VALUE, ...stamps },
      })
      yield* DbRegistry.insertRow({
        table: "instance_identity",
        values: { id: "ident_probe", public_key: "ident-public-key", secret_key: IDENTITY_SECRET, ...stamps },
      })
      yield* DbRegistry.insertRow({
        table: "catalog_provider",
        values: {
          id: "probe-provider",
          layers: JSON.stringify([
            { name: "Probe Provider", request: { headers: { Authorization: PROVIDER_HEADER } } },
          ]),
          ...stamps,
        },
      })

      const credential = yield* message({ op: "rows", table: "credential" })
      expect(credential).not.toContain(CREDENTIAL_VALUE)
      expect(credential).toContain(DbRegistryView.SECRET_CELL)
      expect(credential).toContain("probe-label")

      const identity = yield* message({ op: "rows", table: "instance_identity" })
      expect(identity).not.toContain(IDENTITY_SECRET)
      expect(identity).toContain(DbRegistryView.SECRET_CELL)
      expect(identity).toContain("ident-public-key")

      const provider = yield* message({ op: "rows", table: "catalog_provider" })
      expect(provider).not.toContain(PROVIDER_HEADER)
      expect(provider).toContain(DbRegistryView.SECRET_CELL)
      expect(provider).not.toContain("Probe Provider")
    }),
  )

  it.effect("every config-backed table has a redaction route, and every credential column is declared", () =>
    Effect.gen(function* () {
      const routes = DbRegistryView.configRoutes()
      const backed = DbRegistry.configBackedTables()
      for (const table of backed) expect(`${table}:${routes.has(table)}`).toBe(`${table}:true`)
      for (const table of routes.keys()) expect(`${table}:${backed.has(table)}`).toBe(`${table}:true`)

      const { db } = yield* Database.Service
      const declared = DbRegistryView.secretColumns()
      const names = (yield* DbRegistry.tables()).map((table) => table.name)
      expect(names.length).toBeGreaterThan(30)
      const undeclared: string[] = []
      for (const table of names) {
        const columns = (yield* db
          .all(sql`SELECT name FROM pragma_table_info(${table})`)
          .pipe(Effect.orDie)) as { name: string }[]
        for (const { name } of columns)
          if (DbRegistryView.SECRET_COLUMN_PATTERN.test(name) && declared.get(table)?.has(name) !== true)
            undeclared.push(`${table}.${name}`)
      }
      expect(undeclared).toEqual([])

      const found: string[] = []
      for (const table of names) {
        const columns = (yield* db
          .all(sql`SELECT name FROM pragma_table_info(${table})`)
          .pipe(Effect.orDie)) as { name: string }[]
        for (const { name } of columns)
          if (DbRegistryView.SECRET_COLUMN_PATTERN.test(name)) found.push(`${table}.${name}`)
      }
      expect(found.sort()).toEqual([
        "account.access_token",
        "account.refresh_token",
        "control_account.access_token",
        "control_account.refresh_token",
        "instance_identity.sealing_secret_key",
        "instance_identity.secret_key",
      ])
      expect(declared.get("credential")?.has("value")).toBe(true)
    }),
  )
})
