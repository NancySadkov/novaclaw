import { describe, expect } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { FSUtil } from "@novaclaw/core/fs-util"
import { AgentV2 } from "@novaclaw/core/agent"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { Location } from "@novaclaw/core/location"
import { SessionEffectiveConfig } from "@novaclaw/core/session/effective-config"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionTable } from "@novaclaw/core/session/sql"
import { SessionV2 } from "@novaclaw/core/session"
import { AbsolutePath } from "@novaclaw/core/schema"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"


const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-officer-model-")))

const current = Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(root) })))

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      FSUtil.node,
      SessionStore.node,
      SessionEffectiveConfig.node,
      AgentV2.node,
      AgentConfigStore.node,
    ]),
    [[Location.node, current]],
  ),
)

describe("an officer's configured model", () => {
  it.effect("resolves to the officer's model, not the instance default", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const agents = yield* AgentConfigStore.Service
      yield* agents.setLayers("marshal", [ConfigAgent.Info.make({ model: "chosen-provider/chosen-model" })])
      yield* db
        .insert(SessionTable)
        .values({
          id: SessionV2.ID.make("ses_marshal"),
          slug: "marshal",
          directory: root,
          title: "marshal",
          version: "test",
          agent: "marshal",
        })
        .onConflictDoNothing()
        .run()
        .pipe(Effect.orDie)

      const effective = yield* SessionEffectiveConfig.Service
      const resolved = yield* effective.resolve(SessionV2.ID.make("ses_marshal"))
      expect(resolved.model).toEqual({ providerID: "chosen-provider", id: "chosen-model" })
    }),
  )
})

describe("the CEO's direct-work ceiling (AGENTS.md: Nova manages, does not do project work)", () => {
  it.effect("withholds execution and mutation tools, and it is inherited by spawned workers", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const novaRoot = SessionSchema.ID.make("ses_nova_root")
      yield* db
        .insert(SessionTable)
        .values([
          {
            id: novaRoot,
            slug: "nova",
            directory: root,
            title: "Nova",
            version: "test",
            agent: "nova",
          },
          {
            id: SessionSchema.ID.make("ses_nova_worker"),
            parent_id: novaRoot,
            slug: "nova-worker",
            directory: root,
            title: "worker",
            version: "test",
          },
        ])
        .onConflictDoNothing()
        .run()
        .pipe(Effect.orDie)

      const effective = yield* SessionEffectiveConfig.Service
      const own = yield* effective.resolve(novaRoot)
      expect(own.tools?.["bash"]).toBe(false)
      expect(own.tools?.["edit"]).toBe(false)
      expect(own.tools?.["read"]).toBeUndefined()

      const worker = yield* effective.resolve(SessionSchema.ID.make("ses_nova_worker"))
      expect(worker.tools?.["bash"]).toBe(false)
      expect(worker.tools?.["edit"]).toBe(false)
    }),
  )
})
