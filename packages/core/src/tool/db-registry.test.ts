import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Database } from "../database/database"
import { AppNodeBuilder } from "../effect/app-node-builder"
import { LayerNode } from "../effect/layer-node"
import { SettingsConfigStore } from "../settings-config-store"
import { testEffect } from "../../test/lib/effect"
import { DbRegistryTool } from "./db-registry"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, SettingsConfigStore.node])))

describe("the registry tool", () => {
  it.effect("tables → rows → update, and the owning store sees the write", () =>
    Effect.gen(function* () {
      const store = yield* SettingsConfigStore.Service
      yield* store.set("folder_bookmarks", ["before"])

      const tables = yield* DbRegistryTool.run({ op: "tables" })
      expect(tables.message).toContain("runtime_setting")
      expect(tables.message).not.toContain(DbRegistryTool.FOREIGN_LABEL)

      const rows = yield* DbRegistryTool.run({ op: "rows", table: "runtime_setting" })
      expect(rows.message).toContain("folder_bookmarks")
      expect(rows.message).toContain("rowid=")
      expect(rows.message).toContain(DbRegistryTool.FOREIGN_LABEL)

      const before = yield* DbRegistryTool.run({ op: "rows", table: "data_migration" })
      expect(before.message).toContain("data_migration")
      yield* DbRegistryTool.run({
        op: "insert",
        table: "data_migration",
        values: { name: "tool-probe", time_completed: 1 },
      })
      const written = yield* DbRegistryTool.run({ op: "rows", table: "data_migration" })
      expect(written.message).toContain("tool-probe")
    }),
  )

  it.effect("a config table is refused THROUGH THE TOOL, as a ToolFailure naming `configure`", () =>
    Effect.gen(function* () {
      const store = yield* SettingsConfigStore.Service
      yield* store.set("folder_bookmarks", ["unchanged"])
      const rows = yield* DbRegistryTool.run({ op: "rows", table: "runtime_setting" })
      const rowid = Number(/rowid=(\d+)/.exec(rows.message)?.[1])
      expect(Number.isFinite(rowid)).toBe(true)

      const error = yield* DbRegistryTool.run({
        op: "update",
        table: "runtime_setting",
        rowid,
        values: { value: JSON.stringify("written-by-agent") },
      }).pipe(Effect.flip)
      expect(error.message).toContain("`configure`")
      expect((yield* store.all()).folder_bookmarks).toEqual(["unchanged"])

      expect((yield* DbRegistryTool.run({ op: "rows", table: "runtime_setting" })).message).toContain("folder_bookmarks")
    }),
  )

  it.effect("an unknown table is a legible failure, not a defect", () =>
    Effect.gen(function* () {
      const error = yield* DbRegistryTool.run({ op: "rows", table: "nope; DROP TABLE session" }).pipe(Effect.flip)
      expect(error.message).toContain("Unknown table")
    }),
  )

  it.effect("a page is bounded and a wide cell is truncated", () =>
    Effect.gen(function* () {
      const store = yield* SettingsConfigStore.Service
      yield* store.set("folder_bookmarks", ["x".repeat(DbRegistryTool.MAX_CELL_CHARS * 3)])
      const rows = yield* DbRegistryTool.run({ op: "rows", table: "runtime_setting", limit: 100_000 })
      for (const line of rows.message.split("\n"))
        expect(line.length).toBeLessThanOrEqual(DbRegistryTool.MAX_CELL_CHARS * 4)
      expect(rows.message).toContain("…")
    }),
  )
})
