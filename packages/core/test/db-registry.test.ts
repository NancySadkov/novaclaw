import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { DbRegistry } from "@novaclaw/core/db-registry"
import { Diary } from "@novaclaw/core/diary"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { testEffect } from "./lib/effect"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, SettingsConfigStore.node])))

describe("DbRegistry", () => {
  it.effect("lists tables with row counts and rejects unknown tables", () =>
    Effect.gen(function* () {
      const all = yield* DbRegistry.tables()
      const names = all.map((table) => table.name)
      expect(names).toContain("runtime_setting")
      expect(names).toContain("session")
      expect(names.some((name) => name.startsWith("sqlite_"))).toBe(false)

      const error = yield* DbRegistry.rows({ table: "nope; DROP TABLE session" }).pipe(Effect.flip)
      expect(error._tag).toBe("DbRegistry.RegistryError")
    }),
  )

  it.effect("pages rows and edits + deletes by rowid, visible to the owning store", () =>
    Effect.gen(function* () {
      const store = yield* SettingsConfigStore.Service
      yield* store.set("snapshots", false)
      yield* store.set("folder_bookmarks", ["before-edit"])

      const page = yield* DbRegistry.rows({ table: "runtime_setting", limit: 10 })
      expect(page.rowCount).toBe(2)
      expect(page.columns).toContain("key")
      expect(page.columns).toContain("value")
      const bookmarkRow = page.rows.find((row) => row.values.key === "folder_bookmarks")!
      expect(bookmarkRow).toBeDefined()
      expect(String(bookmarkRow.values.value)).toContain("before-edit")

      yield* DbRegistry.updateRow({
        table: "runtime_setting",
        rowid: bookmarkRow.rowid,
        values: { value: JSON.stringify(["after-edit"]), ignored_column: "dropped" },
      })
      expect((yield* store.all()).folder_bookmarks).toEqual(["after-edit"])

      yield* DbRegistry.deleteRow({ table: "runtime_setting", rowid: bookmarkRow.rowid })
      expect((yield* store.all()).folder_bookmarks).toBeUndefined()
      expect((yield* DbRegistry.rows({ table: "runtime_setting" })).rowCount).toBe(1)
    }),
  )

  it.effect("update with no known columns errors instead of writing", () =>
    Effect.gen(function* () {
      const error = yield* DbRegistry.updateRow({
        table: "runtime_setting",
        rowid: 1,
        values: { bogus: 1 },
      }).pipe(Effect.flip)
      expect(error._tag).toBe("DbRegistry.RegistryError")
    }),
  )

  it.effect("refuses every write to the migration journal, and still permits data_migration", () =>
    Effect.gen(function* () {
      const names = (yield* DbRegistry.tables()).map((table) => table.name)
      expect(names).toContain("migration")
      expect(names).toContain("data_migration")

      const journal = yield* DbRegistry.rows({ table: "migration", limit: 500 })
      expect(journal.columns).toContain("id")
      expect(journal.rowCount).toBeGreaterThan(0)
      const victim = journal.rows[0]!

      const writes = {
        update: DbRegistry.updateRow({
          table: "migration",
          rowid: victim.rowid,
          values: { time_completed: 0 },
        }),
        insert: DbRegistry.insertRow({
          table: "migration",
          values: { id: "99999999999999_not_a_real_migration", time_completed: 0 },
        }),
        delete: DbRegistry.deleteRow({ table: "migration", rowid: victim.rowid }),
      }
      for (const [what, write] of Object.entries(writes)) {
        const error = yield* write.pipe(Effect.flip)
        expect(`${what}:${error._tag}`).toBe(`${what}:DbRegistry.RegistryError`)
        expect(error.message).toContain("read-only")
      }
      const after = yield* DbRegistry.rows({ table: "migration", limit: 500 })
      expect(after.rowCount).toBe(journal.rowCount)
      expect(after.rows.map((row) => row.values.id)).toEqual(journal.rows.map((row) => row.values.id))
      expect(after.rows.find((row) => row.rowid === victim.rowid)?.values.time_completed).toBe(
        victim.values.time_completed,
      )

      yield* DbRegistry.insertRow({
        table: "data_migration",
        values: { name: "registry-guard-probe", time_completed: 1 },
      })
      const probe = (yield* DbRegistry.rows({ table: "data_migration" })).rows.find(
        (row) => row.values.name === "registry-guard-probe",
      )
      expect(probe).toBeDefined()
      yield* DbRegistry.updateRow({ table: "data_migration", rowid: probe!.rowid, values: { time_completed: 2 } })
      expect(
        (yield* DbRegistry.rows({ table: "data_migration" })).rows.find((row) => row.rowid === probe!.rowid)?.values
          .time_completed,
      ).toBe(2)
      const before = (yield* DbRegistry.rows({ table: "data_migration" })).rowCount
      yield* DbRegistry.deleteRow({ table: "data_migration", rowid: probe!.rowid })
      const remaining = yield* DbRegistry.rows({ table: "data_migration" })
      expect(remaining.rowCount).toBe(before - 1)
      expect(remaining.rows.some((row) => row.values.name === "registry-guard-probe")).toBe(false)
    }),
  )

  it.effect("🔴 no AGENT may read or change any colleague's memory through the registry; a developer still may", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* Diary.store(db).remember("agt_00000000000000aa", "gate code 4417", Diary.DEFAULT_CAPS, Date.now())
      for (const table of DbRegistry.privateTables()) {
        const read = yield* DbRegistry.rows({ table, reader: "agent" }).pipe(Effect.flip)
        expect(read.message).toContain("own diary")
        const write = yield* DbRegistry.deleteRow({ table, rowid: 1, writer: "agent" }).pipe(Effect.flip)
        expect(write.message).toContain("own diary")
        expect((yield* DbRegistry.rows({ table })).rowCount).toBe(1)
      }
      expect([...DbRegistry.privateTables()].sort()).toEqual(["agent_diary"])
    }),
  )

  it.effect("an AGENT may not write a config-backed table; a developer still may", () =>
    Effect.gen(function* () {
      const store = yield* SettingsConfigStore.Service
      yield* store.set("folder_bookmarks", ["set-by-developer"])
      const row = (yield* DbRegistry.rows({ table: "runtime_setting" })).rows.find(
        (row) => row.values.key === "folder_bookmarks",
      )!
      expect(row).toBeDefined()

      const refusals = {
        update: DbRegistry.updateRow({
          table: "runtime_setting",
          rowid: row.rowid,
          values: { value: JSON.stringify(["set-by-agent"]) },
          writer: "agent",
        }),
        insert: DbRegistry.insertRow({
          table: "runtime_setting",
          values: { key: "snapshots", value: JSON.stringify(false) },
          writer: "agent",
        }),
        delete: DbRegistry.deleteRow({ table: "runtime_setting", rowid: row.rowid, writer: "agent" }),
      }
      for (const [what, write] of Object.entries(refusals)) {
        const error = yield* write.pipe(Effect.flip)
        expect(`${what}:${error._tag}`).toBe(`${what}:DbRegistry.RegistryError`)
        expect(error.message).toContain("`configure`")
      }
      expect((yield* store.all()).folder_bookmarks).toEqual(["set-by-developer"])

      yield* DbRegistry.updateRow({
        table: "runtime_setting",
        rowid: row.rowid,
        values: { value: JSON.stringify(["still-editable"]) },
      })
      expect((yield* store.all()).folder_bookmarks).toEqual(["still-editable"])

      yield* DbRegistry.insertRow({
        table: "data_migration",
        values: { name: "agent-write-probe", time_completed: 1 },
        writer: "agent",
      })
      expect(
        (yield* DbRegistry.rows({ table: "data_migration" })).rows.some(
          (row) => row.values.name === "agent-write-probe",
        ),
      ).toBe(true)
    }),
  )

  it.effect("the config-backed set covers every table the config write router targets", () =>
    Effect.gen(function* () {
      const declared = DbRegistry.configBackedTables()
      const existing = new Set((yield* DbRegistry.tables()).map((table) => table.name))
      for (const table of declared) expect(`${table}:${existing.has(table)}`).toBe(`${table}:true`)
      expect(declared.size).toBe(7)
      expect(declared.has("runtime_setting")).toBe(true)
      expect(declared.has("session")).toBe(false)
      expect(declared.has("data_migration")).toBe(false)
    }),
  )
})
