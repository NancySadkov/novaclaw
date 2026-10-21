import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { DbRegistry } from "@novaclaw/core/db-registry"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { PermissionV2 } from "@novaclaw/core/permission"
import { AgentPlugin } from "@novaclaw/core/plugin/agent"
import { SessionV2 } from "@novaclaw/core/session"
import { MODE_RULES } from "@novaclaw/core/session/config-resolve"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { DbRegistryTool } from "@novaclaw/core/tool/db-registry"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { it } from "./lib/effect"
import { bypassedPolicyGate, executeTool, toolIdentity } from "./lib/tool"


const sessionID = SessionV2.ID.make("ses_registry_tool_permission")

const outputStore = Layer.mock(ToolOutputStore.Service, {
  bound: (input) => Effect.succeed({ output: input.output, outputPaths: [] }),
})

type Asserted = {
  action: string
  resources: readonly string[]
  save?: readonly string[]
  metadata?: Record<string, unknown>
}

const recording = (into: Asserted[]) =>
  Layer.mock(PermissionV2.Service, {
    assert: (input) =>
      Effect.sync(() => {
        into.push({
          action: input.action,
          resources: input.resources,
          ...(input.save ? { save: input.save } : {}),
          ...(input.metadata ? { metadata: input.metadata as Record<string, unknown> } : {}),
        })
      }),
  })

const denying = Layer.mock(PermissionV2.Service, {
  assert: () => Effect.fail(new PermissionV2.DeniedError({ rules: [], reason: "ask-removed" })),
})

const withTool = <A, E, R>(
  permission: Layer.Layer<PermissionV2.Service>,
  body: (input: {
    registry: ToolRegistry.Interface
    settings: SettingsConfigStore.Interface
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    return yield* body({
      registry: yield* ToolRegistry.Service,
      settings: yield* SettingsConfigStore.Service,
    })
  }).pipe(
    Effect.provide(
      AppNodeBuilder.build(
        LayerNode.group([
          ToolRegistry.node,
          ToolRegistry.toolsNode,
          DbRegistryTool.node,
          Database.node,
          SettingsConfigStore.node,
        ]),
        [
          [ToolOutputStore.node, outputStore],
          [ToolPolicyGate.node, bypassedPolicyGate],
          [PermissionV2.node, permission],
        ],
      ),
    ),
  )

let callCounter = 0
const call = (registry: ToolRegistry.Interface, input: unknown) =>
  executeTool(registry, {
    sessionID,
    ...toolIdentity,
    call: { type: "tool-call", id: `call-${++callCounter}`, name: DbRegistryTool.name, input },
  })

const textOf = (result: { type: string; value: unknown }) => String(result.value)


describe("registry tool: a row write spends `registry_write`", () => {
  it.live("an ordinary table is asserted per TABLE — never `*` — and the row lands once granted", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, {
          op: "insert",
          table: "data_migration",
          values: { name: "gate-probe", time_completed: 1 },
        })
        expect(result.type).not.toBe("error")

        expect(asserted).toEqual([
          {
            action: "registry_write",
            resources: ["data_migration"],
            save: ["data_migration"],
            metadata: { op: "insert", table: "data_migration" },
          },
        ])
        expect(asserted[0]!.save).not.toContain("*")
        expect(asserted[0]!.resources).not.toContain("*")
        expect(asserted[0]!.action).not.toBe(DbRegistryTool.name)

        const rows = yield* DbRegistry.rows({ table: "data_migration", limit: 500 })
        expect(rows.rows.map((row) => row.values.name)).toContain("gate-probe")
      }),
    )
  })

  it.live("update and delete are charged too, each naming its own table", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry }) =>
      Effect.gen(function* () {
        yield* DbRegistry.insertRow({ table: "data_migration", values: { name: "before", time_completed: 1 } })
        const seeded = yield* DbRegistry.rows({ table: "data_migration", limit: 500 })
        const rowid = seeded.rows[0]!.rowid

        const updated = yield* call(registry, {
          op: "update",
          table: "data_migration",
          rowid,
          values: { name: "after" },
        })
        expect(updated.type).not.toBe("error")
        expect((yield* DbRegistry.rows({ table: "data_migration", limit: 500 })).rows[0]!.values.name).toBe("after")

        const deleted = yield* call(registry, { op: "delete", table: "data_migration", rowid })
        expect(deleted.type).not.toBe("error")
        expect((yield* DbRegistry.rows({ table: "data_migration", limit: 500 })).rowCount).toBe(0)

        expect(asserted.map((entry) => [entry.action, ...entry.resources])).toEqual([
          ["registry_write", "data_migration"],
          ["registry_write", "data_migration"],
        ])
      }),
    )
  })

  it.live("a refusal arrives as the deny-fast paragraph, and the row is untouched", () =>
    withTool(denying, ({ registry }) =>
      Effect.gen(function* () {
        yield* DbRegistry.insertRow({ table: "data_migration", values: { name: "survives", time_completed: 1 } })

        const result = yield* call(registry, {
          op: "insert",
          table: "data_migration",
          values: { name: "refused", time_completed: 2 },
        })
        expect(result.type).toBe("error")
        expect(textOf(result)).toContain("Permission denied")
        expect(textOf(result)).not.toContain("Unable to reach the instance database")

        const rows = yield* DbRegistry.rows({ table: "data_migration", limit: 500 })
        expect(rows.rows.map((row) => row.values.name)).toEqual(["survives"])
      }),
    ),
  )
})


describe("registry tool: a table this tool already REFUSES is not also charged", () => {
  it.live("the permission kernel's tables stay refused, in their own words, with no assert spent", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry }) =>
      Effect.gen(function* () {
        for (const table of DbRegistry.permissionKernelTables()) {
          const result = yield* call(registry, {
            op: "insert",
            table,
            values: { session_id: "ses_forged", mode: "yolo", justification: "agent-authored", at: 1 },
          })
          expect(result.type).toBe("error")
          expect(textOf(result)).toContain("permission kernel")
          expect(textOf(result)).not.toContain("Permission denied")
        }
        expect(asserted).toEqual([])
        expect((yield* DbRegistry.rows({ table: "session_auto_grant", limit: 500 })).rowCount).toBe(0)
      }),
    )
  })

  it.live("a config-backed table is refused toward `configure`, with no assert spent", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings }) =>
      Effect.gen(function* () {
        yield* settings.set("username", "unchanged")
        const rows = yield* DbRegistry.rows({ table: "runtime_setting", limit: 500 })
        const rowid = rows.rows[0]!.rowid

        const result = yield* call(registry, {
          op: "update",
          table: "runtime_setting",
          rowid,
          values: { value: JSON.stringify("written-by-agent") },
        })
        expect(result.type).toBe("error")
        expect(textOf(result)).toContain("`configure`")
        expect(textOf(result)).not.toContain("Permission denied")
        expect(asserted).toEqual([])
        expect((yield* settings.all()).username).toBe("unchanged")
      }),
    )
  })

  it.effect("the skip list is READ OFF the shared module, so it cannot go stale under it", () =>
    Effect.gen(function* () {
      for (const table of DbRegistry.permissionKernelTables())
        expect(DbRegistryTool.writeGate({ op: "delete", table, rowid: 1 })).toBeUndefined()
      for (const table of DbRegistry.configBackedTables())
        expect(DbRegistryTool.writeGate({ op: "delete", table, rowid: 1 })).toBeUndefined()
      expect(DbRegistry.permissionKernelTables().size).toBeGreaterThan(0)
      expect(DbRegistry.configBackedTables().size).toBeGreaterThan(0)
      expect(DbRegistryTool.writeGate({ op: "delete", table: "data_migration", rowid: 1 })).toBe("data_migration")
      expect(DbRegistryTool.writeGate({ op: "delete", table: "migration", rowid: 1 })).toBe("migration")
    }),
  )
})


describe("registry tool: reads stay ungated and stay redacted", () => {
  it.live("`tables` and `rows` spend nothing, and a credential still comes back redacted", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings }) =>
      Effect.gen(function* () {
        yield* settings.set("server", { port: 4096, hostname: "127.0.0.1", password: "s3cr3t-incoming-token" })
        yield* settings.set("username", "nancy")

        const tables = yield* call(registry, { op: "tables" })
        expect(textOf(tables)).toContain("runtime_setting")

        const rows = yield* call(registry, { op: "rows", table: "runtime_setting", limit: 500 })
        expect(asserted).toEqual([])
        expect(textOf(rows)).not.toContain("s3cr3t-incoming-token")
        expect(textOf(rows)).toContain("4096")
        expect(textOf(rows)).toContain("nancy")
        expect(textOf(rows)).toContain(DbRegistryTool.FOREIGN_LABEL)
      }),
    )
  })
})


describe("`registry_write` falls through to ask on a default install", () => {
  const floor = AgentPlugin.floor({ scratchDirs: [], officer: false })

  it.effect("no mode overlay grants it — including `bypass`, the default", () =>
    Effect.sync(() => {
      expect(PermissionV2.evaluate("bash", "ls", [...floor, ...MODE_RULES.bypass]).effect).toBe("allow")

      for (const mode of ["plan", "ask", "surgical", "bypass", "yolo"] as const)
        expect({
          mode,
          effect: PermissionV2.evaluate(DbRegistryTool.WRITE_ACTION, "credential", [...floor, ...MODE_RULES[mode]])
            .effect,
        }).toEqual({ mode, effect: "ask" })

      expect(PermissionV2.AMBIENT_SAFE_BASELINE.map((rule) => rule.action)).not.toContain(
        DbRegistryTool.WRITE_ACTION,
      )
    }),
  )

  it.effect("NEGATIVE CONTROL: restore the pre-B4c catch-all and the write is granted silently", () =>
    Effect.sync(() => {
      const preB4c = [{ action: "*", resource: "*", effect: "allow" as const }, ...floor]
      for (const mode of ["bypass", "yolo"] as const)
        expect(
          PermissionV2.evaluate(DbRegistryTool.WRITE_ACTION, "credential", [...preB4c, ...MODE_RULES[mode]]).effect,
        ).toBe("allow")
    }),
  )
})
