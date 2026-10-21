import { describe, expect } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect, Exit, Schema } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { Config } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { RuntimeSettingTable } from "@novaclaw/core/settings-config/sql"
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

const decodeInfo = Schema.decodeUnknownSync(Config.Info)

const COMMITTED = "the-committed-password"

const INVALID_FIELD = "damaged"
const INVALID_SECRET = "invalid stored value"

const storedServer = Effect.fn("storedServer")(function* () {
  const { db } = yield* Database.Service
  const row = yield* db.select().from(RuntimeSettingTable).where(eq(RuntimeSettingTable.key, "server")).get()
  return row?.value as { port?: number; password?: unknown } | undefined
})

const damageThePassword = Effect.fn("damageThePassword")(function* () {
  const { db } = yield* Database.Service
  yield* db
    .update(RuntimeSettingTable)
    .set({ value: { port: 4096, password: { [INVALID_FIELD]: INVALID_SECRET } } })
    .where(eq(RuntimeSettingTable.key, "server"))
    .run()
})

describe("a config write that fails must not change what the API authenticates against", () => {
  it.effect("🔴 a rolled-back apply leaves the live incoming password on the COMMITTED value", () =>
    Effect.gen(function* () {
      const store = yield* SettingsConfigStore.Service
      const references = yield* ReferenceConfigStore.Service
      yield* store.set("server", { port: 4096, password: COMMITTED })
      expect(yield* store.serverPassword()).toBe(COMMITTED)

      const failingReferences = ReferenceConfigStore.Service.of({
        references: () => references.references(),
        removeReference: (name) => references.removeReference(name),
        isEmpty: () => references.isEmpty(),
        setLayers: () => Effect.die(new Error("reference store write failed")),
      })

      const exit = yield* ConfigStoreWrite.apply(
        decodeInfo({
          server: { password: "never-stored" },
          references: { docs: "https://git.example.test/example/docs.git" },
        }),
      ).pipe(Effect.provideService(ReferenceConfigStore.Service, failingReferences), Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)

      expect(yield* storedServer()).toEqual({ port: 4096, password: COMMITTED })
      expect(yield* store.serverPassword()).toBe(COMMITTED)
    }),
  )

  it.effect("🔴 a refused remove does not leave the instance OPEN", () =>
    Effect.gen(function* () {
      const store = yield* SettingsConfigStore.Service
      yield* store.set("server", { port: 4096, password: COMMITTED })

      const exit = yield* ConfigStoreWrite.remove([
        ["server", "password"],
        ["snapshots", "nested"],
      ]).pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)

      expect(yield* storedServer()).toEqual({ port: 4096, password: COMMITTED })
      const live = yield* store.serverPassword()
      expect(live).not.toBeUndefined()
      expect(live).toBe(COMMITTED)
    }),
  )
})

describe("an unrelated write must never overwrite a malformed password", () => {
  it.effect("🔴 a `server` patch applied while DAMAGED leaves the malformed value byte-identical", () =>
    Effect.gen(function* () {
      const store = yield* SettingsConfigStore.Service
      yield* store.set("server", { port: 4096, password: "placeholder" })
      yield* damageThePassword()


      const standIn = ((yield* store.all()).server as { password: string }).password
      expect(standIn).not.toBe("placeholder")
      expect(standIn.length).toBeGreaterThanOrEqual(32)
      expect(yield* store.unreadable()).toEqual([{ path: "server.password" }])

      yield* ConfigStoreWrite.apply(decodeInfo({ server: { port: 4097 } }))

      const value = yield* storedServer()
      expect(value?.port).toBe(4097)
      expect((value?.password as Record<string, string>)[INVALID_FIELD]).toBe(INVALID_SECRET)
      expect(JSON.stringify(value)).not.toContain(standIn)
      expect(yield* store.unreadable()).toEqual([{ path: "server.password" }])
    }),
  )

  it.effect("🔴 a nested `server` REMOVE while damaged leaves the malformed value byte-identical", () =>
    Effect.gen(function* () {
      const store = yield* SettingsConfigStore.Service
      yield* store.set("server", { port: 4096, password: "placeholder" })
      yield* damageThePassword()
      const standIn = ((yield* store.all()).server as { password: string }).password

      yield* ConfigStoreWrite.remove([["server", "port"]])

      const value = yield* storedServer()
      expect(value?.port).toBeUndefined()
      expect((value?.password as Record<string, string>)[INVALID_FIELD]).toBe(INVALID_SECRET)
      expect(JSON.stringify(value)).not.toContain(standIn)
    }),
  )

  it.effect("🔴 a NEW password still lands while damaged, and clears the damage", () =>
    Effect.gen(function* () {
      const store = yield* SettingsConfigStore.Service
      yield* store.set("server", { port: 4096, password: "placeholder" })
      yield* damageThePassword()
      yield* store.all()

      yield* ConfigStoreWrite.apply(decodeInfo({ server: { password: "repaired-by-the-operator" } }))

      expect((yield* storedServer())?.password).toBe("repaired-by-the-operator")
      expect(yield* store.serverPassword()).toBe("repaired-by-the-operator")
      expect(yield* store.unreadable()).toEqual([])
    }),
  )
})
