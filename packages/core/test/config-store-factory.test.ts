import { describe, expect } from "bun:test"
import { sql } from "drizzle-orm"
import { Effect, Logger, Schema } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { ConfigCommand } from "@novaclaw/core/config/command"
import { ConfigProvider } from "@novaclaw/core/config/provider"
import { ConfigStoreFactory } from "@novaclaw/core/config-store-factory"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { ProviderV2 } from "@novaclaw/core/provider"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { testEffect } from "./lib/effect"


const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      AgentConfigStore.node,
      CatalogStore.node,
      CommandConfigStore.node,
      ReferenceConfigStore.node,
      SettingsConfigStore.node,
    ]),
  ),
)

const withWarningRecords = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const records: unknown[][] = []
    const collector = Logger.make((options: Logger.Options<unknown>) => {
      if (options.logLevel !== "Warn") return
      records.push(Array.isArray(options.message) ? [...options.message] : [options.message])
    })
    return effect.pipe(
      Effect.provide(Logger.layer([collector])),
      Effect.map((value) => ({ value, records })),
    )
  })

const decodeProvider = Schema.decodeUnknownSync(ConfigProvider.Info)
const decodeAgent = Schema.decodeUnknownSync(ConfigAgent.Info)
const decodeCommand = Schema.decodeUnknownSync(ConfigCommand.Info)


interface LayeredCase {
  readonly label: string
  readonly table: string
  readonly keyColumn: string
  readonly read: () => Effect.Effect<Record<string, readonly unknown[]>>
  readonly set: (name: string, layers: readonly unknown[]) => Effect.Effect<void>
  readonly remove: (name: string) => Effect.Effect<void>
  readonly isEmpty: () => Effect.Effect<boolean>
  readonly layers: readonly [unknown, unknown]
  readonly notAList: string
  readonly mixed: string
  readonly kind: string
}

const layeredCases = Effect.gen(function* () {
  const catalog = yield* CatalogStore.Service
  const agents = yield* AgentConfigStore.Service
  const commands = yield* CommandConfigStore.Service
  const references = yield* ReferenceConfigStore.Service
  const cases: LayeredCase[] = [
    {
      label: "CatalogStore",
      table: "catalog_provider",
      keyColumn: "id",
      read: () => catalog.providers(),
      set: (name, layers) => catalog.setLayers(ProviderV2.ID.make(name), layers as ConfigProvider.Info[]),
      remove: (name) => catalog.removeProvider(ProviderV2.ID.make(name)),
      isEmpty: () => catalog.isEmpty(),
      layers: [decodeProvider({ name: "First" }), decodeProvider({ name: "Second" })],
      notAList: '"nope"',
      mixed: '[{"name":"Fine"},123]',
      kind: "provider",
    },
    {
      label: "AgentConfigStore",
      table: "agent_config",
      keyColumn: "name",
      read: () => agents.agents(),
      set: (name, layers) => agents.setLayers(name, layers as ConfigAgent.Info[]),
      remove: (name) => agents.removeAgent(name),
      isEmpty: () => agents.isEmpty(),
      layers: [decodeAgent({ description: "first" }), decodeAgent({ hidden: true })],
      notAList: '"nope"',
      mixed: '[{"description":"fine"},123]',
      kind: "agent",
    },
    {
      label: "CommandConfigStore",
      table: "command_config",
      keyColumn: "name",
      read: () => commands.commands(),
      set: (name, layers) => commands.setLayers(name, layers as ConfigCommand.Info[]),
      remove: (name) => commands.removeCommand(name),
      isEmpty: () => commands.isEmpty(),
      layers: [decodeCommand({ template: "first" }), decodeCommand({ template: "second", subtask: true })],
      notAList: '"nope"',
      mixed: '[{"template":"fine"},123]',
      kind: "command",
    },
    {
      label: "ReferenceConfigStore",
      table: "reference_config",
      keyColumn: "name",
      read: () => references.references(),
      set: (name, layers) => references.setLayers(name, layers as string[]),
      remove: (name) => references.removeReference(name),
      isEmpty: () => references.isEmpty(),
      layers: ["https://example.test/first.git", "https://example.test/second.git"],
      notAList: '"nope"',
      mixed: '["https://example.test/fine.git",123]',
      kind: "reference alias",
    },
  ]
  return cases
})

describe("every layered store (one factory, four stores)", () => {
  it.effect("batches multiple unreadable rows into one counted, local-only record", () =>
    Effect.gen(function* () {
      const reported = new Set<string>()
      const { records } = yield* withWarningRecords(
        ConfigStoreFactory.warnUnreadable(reported, ["alpha: invalid", "beta: missing key"], {
          kind: "agent",
          table: "agent_config",
        }),
      )

      expect(records).toEqual([
        [
          { event: "config.store.read.degraded" },
          "stored config rows failed validation and are unavailable; every other row still loaded. Fix or delete the named rows in the Registry app.",
          {
            "config.kind": "agent",
            "config.table": "agent_config",
            "config.invalid": 2,
            "config.rows": "  - alpha: invalid\n  - beta: missing key",
          },
        ],
      ])
    }),
  )

  it.effect("round-trips layers IN ORDER, replaces on set, removes, and reports emptiness", () =>
    Effect.gen(function* () {
      for (const store of yield* layeredCases) {
        expect(yield* store.isEmpty(), `${store.label} did not start empty`).toBe(true)

        yield* store.set("alpha", store.layers)
        expect(yield* store.isEmpty(), store.label).toBe(false)
        expect((yield* store.read())["alpha"], store.label).toEqual([...store.layers])
        expect((yield* store.read())["alpha"], store.label).not.toEqual([store.layers[1], store.layers[0]])

        yield* store.set("alpha", [store.layers[1]])
        expect((yield* store.read())["alpha"], store.label).toEqual([store.layers[1]])

        yield* store.remove("alpha")
        expect(yield* store.isEmpty(), store.label).toBe(true)
      }
    }),
  )

  it.effect("an unreadable row costs exactly that row, and is NAMED with its table", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      for (const store of yield* layeredCases) {
        yield* store.set("healthy", [store.layers[0]])
        yield* db
          .run(
            sql`INSERT INTO ${sql.identifier(store.table)} (${sql.identifier(store.keyColumn)}, layers, time_created, time_updated)
                VALUES ('broken', ${store.notAList}, 0, 0)`,
          )
          .pipe(Effect.orDie)

        const { value, records } = yield* withWarningRecords(store.read())
        expect(Object.keys(value).sort(), store.label).toEqual(["healthy"])
        expect(value["healthy"], store.label).toEqual([store.layers[0]])

        expect(records, store.label).toHaveLength(1)
        expect(records[0], store.label).toEqual([
          { event: "config.store.read.degraded" },
          "stored config rows failed validation and are unavailable; every other row still loaded. Fix or delete the named rows in the Registry app.",
          {
            "config.kind": store.kind,
            "config.table": store.table,
            "config.invalid": 1,
            "config.rows": expect.stringContaining("broken:"),
          },
        ])
        expect(JSON.stringify(records[0]), store.label).not.toContain("healthy:")

        expect((yield* withWarningRecords(store.read())).records, store.label).toEqual([])

        const remaining = (yield* db
          .get(sql`SELECT count(*) AS count FROM ${sql.identifier(store.table)}`)
          .pipe(Effect.orDie)) as { count: number }
        expect(remaining.count, store.label).toBe(2)
      }
    }),
  )

  it.effect("a partly-readable row is dropped WHOLE — never half-decoded", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      for (const store of yield* layeredCases) {
        yield* db
          .run(
            sql`INSERT INTO ${sql.identifier(store.table)} (${sql.identifier(store.keyColumn)}, layers, time_created, time_updated)
                VALUES ('partly', ${store.mixed}, 0, 0)`,
          )
          .pipe(Effect.orDie)

        const { value, records } = yield* withWarningRecords(store.read())
        expect(value["partly"], store.label).toBeUndefined()
        expect(JSON.stringify(value), `${store.label} leaked the readable layer of a broken row`).not.toContain("fine")
        expect(records, store.label).toHaveLength(1)
        expect(records[0], store.label).toEqual([
          { event: "config.store.read.degraded" },
          "stored config rows failed validation and are unavailable; every other row still loaded. Fix or delete the named rows in the Registry app.",
          {
            "config.kind": store.kind,
            "config.table": store.table,
            "config.invalid": 1,
            "config.rows": expect.stringContaining("partly:"),
          },
        ])
      }
    }),
  )
})


interface DefaultRefCase {
  readonly label: string
  readonly get: () => Effect.Effect<string | undefined>
  readonly set: (value: string) => Effect.Effect<void>
  readonly setIfEmpty: (value: string) => Effect.Effect<void>
  readonly clear: () => Effect.Effect<void>
}

const defaultRefCases = Effect.gen(function* () {
  const catalog = yield* CatalogStore.Service
  const agents = yield* AgentConfigStore.Service
  const cases: DefaultRefCase[] = [
    {
      label: "CatalogStore default_model (catalog_setting)",
      get: () => catalog.getDefault(),
      set: (value) => catalog.setDefault(value),
      setIfEmpty: (value) => catalog.setDefaultIfEmpty(value),
      clear: () => catalog.clearDefault(),
    },
    {
      label: "AgentConfigStore default_agent (agent_setting)",
      get: () => agents.getDefault(),
      set: (value) => agents.setDefault(value),
      setIfEmpty: (value) => agents.setDefaultIfEmpty(value),
      clear: () => agents.clearDefault(),
    },
  ]
  return cases
})

describe("every key/value store (one factory, three tables)", () => {
  it.effect("the singleton default refs: explicit set wins, setIfEmpty never clobbers", () =>
    Effect.gen(function* () {
      for (const store of yield* defaultRefCases) {
        expect(yield* store.get(), store.label).toBeUndefined()
        yield* store.setIfEmpty("first")
        expect(yield* store.get(), store.label).toBe("first")
        yield* store.setIfEmpty("second")
        expect(yield* store.get(), `${store.label}: the transitional seed clobbered a user value`).toBe("first")
        yield* store.set("second")
        expect(yield* store.get(), store.label).toBe("second")
      }
    }),
  )

  it.effect("clear deletes the ROW, so setIfEmpty seeds again — and a stored '' blocks it, by design", () =>
    Effect.gen(function* () {
      for (const store of yield* defaultRefCases) {
        yield* store.set("doomed")
        yield* store.clear()
        expect(yield* store.get(), store.label).toBeUndefined()
        yield* store.setIfEmpty("reseeded")
        expect(yield* store.get(), `${store.label}: clear left a row behind`).toBe("reseeded")

        yield* store.set("")
        yield* store.setIfEmpty("would-clobber")
        expect(yield* store.get(), `${store.label}: treated a falsy VALUE as an absent ROW`).toBe("")
      }
    }),
  )

  it.effect("the settings store is the same factory: set replaces, remove deletes the row", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      expect(yield* settings.isEmpty()).toBe(true)
      yield* settings.set("folder_bookmarks", ["first"])
      yield* settings.set("snapshots", false)
      expect(yield* settings.all()).toEqual({ folder_bookmarks: ["first"], snapshots: false })
      yield* settings.set("folder_bookmarks", ["second"])
      expect((yield* settings.all()).folder_bookmarks).toEqual(["second"])
      yield* settings.remove("folder_bookmarks")
      yield* settings.remove("snapshots")
      expect(yield* settings.all()).toEqual({})
      expect(yield* settings.isEmpty()).toBe(true)
    }),
  )
})
