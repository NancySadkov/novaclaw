import { describe, expect } from "bun:test"
import { Cause, Effect, Exit, Layer } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { PermissionV2 } from "@novaclaw/core/permission"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionTable } from "@novaclaw/core/session/sql"
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionAutoGrant } from "@novaclaw/core/session/auto-grant"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"


const current = Layer.succeed(
  Location.Service,
  Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionStore.node,
      SessionAutoGrant.node,
      AgentV2.node,
      PermissionV2.node,
      SettingsConfigStore.node,
    ]),
    [[Location.node, current]],
  ),
)

const insert = (input: {
  readonly id: string
  readonly type?: "interactive" | "sub-agent" | "goal-oriented"
  readonly permissionMode?: "plan" | "ask" | "surgical" | "bypass" | "yolo"
  readonly parentID?: string
}) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(SessionTable)
      .values({
        id: SessionV2.ID.make(input.id),
        slug: input.id,
        directory: "/project",
        title: input.id,
        version: "test",
        agent: "test",
        ...(input.type ? { type: input.type } : {}),
        ...(input.permissionMode ? { permission_mode: input.permissionMode } : {}),
        ...(input.parentID ? { parent_id: SessionV2.ID.make(input.parentID) } : {}),
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
  })

const setRules = Effect.gen(function* () {
  const agents = yield* AgentV2.Service
  yield* agents.transform((editor) =>
    editor.update(AgentV2.ID.make("test"), (agent) => {
      agent.permissions = []
    }),
  )
})

const setup = Effect.gen(function* () {
  yield* (yield* SessionAutoGrant.Service).clear()
  yield* setRules
})

const setGrant = (sessionID: string, grant: SessionAutoGrant.Grant) =>
  Effect.flatMap(SessionAutoGrant.Service, (store) => store.set(sessionID, grant))
const clearGrants = Effect.flatMap(SessionAutoGrant.Service, (store) => store.clear())

const verdict = (sessionID: string, action: string, resource: string) =>
  Effect.gen(function* () {
    const service = yield* PermissionV2.Service
    return (yield* service.ask({ sessionID: SessionV2.ID.make(sessionID), action, resources: [resource] })).effect
  })

describe("auto mode reaches the live evaluator", () => {
  it.effect("a self-grant NARROWS a real verdict, and clearing it restores the user's mode", () =>
    Effect.gen(function* () {
      yield* setup
      yield* insert({ id: "ses_auto_one", permissionMode: "bypass" })

      expect(yield* verdict("ses_auto_one", "write", "src/x.ts")).toBe("allow")

      yield* setGrant("ses_auto_one", {
        mode: "plan",
        justification: "reading the codebase first; I will not change anything yet",
        at: Date.now(),
      })
      expect(yield* verdict("ses_auto_one", "write", "src/x.ts")).toBe("deny")

      yield* clearGrants
      expect(yield* verdict("ses_auto_one", "write", "src/x.ts")).toBe("allow")
    }),
  )

  it.effect("a grant MORE capable than the user's pick changes nothing — it cannot widen", () =>
    Effect.gen(function* () {
      yield* setup
      yield* insert({ id: "ses_auto_widen", permissionMode: "ask" })

      const before = yield* verdict("ses_auto_widen", "write", "src/x.ts")
      expect(before).toBe("deny")
      yield* setGrant("ses_auto_widen", { mode: "yolo", justification: "trust me", at: Date.now() })
      expect(yield* verdict("ses_auto_widen", "write", "src/x.ts")).toBe(before)
    }),
  )

  it.effect("a PARENT's self-revocation follows into a child that never called the tool", () =>
    Effect.gen(function* () {
      yield* setup
      yield* insert({ id: "ses_auto_root", permissionMode: "bypass" })
      yield* insert({ id: "ses_auto_kid", parentID: "ses_auto_root" })

      expect(yield* verdict("ses_auto_kid", "write", "src/x.ts")).toBe("allow")

      yield* setGrant("ses_auto_root", {
        mode: "plan",
        justification: "handing off; the helper only needs to read",
        at: Date.now(),
      })
      expect(yield* verdict("ses_auto_kid", "write", "src/x.ts")).toBe("deny")

      yield* clearGrants
      expect(yield* verdict("ses_auto_kid", "write", "src/x.ts")).toBe("allow")
    }),
  )

  it.effect("an UNATTENDED chain cannot hold `yolo` once it self-manages", () =>
    Effect.gen(function* () {
      yield* setup
      yield* insert({ id: "ses_auto_unattended", type: "goal-oriented", permissionMode: "yolo" })

      expect(yield* verdict("ses_auto_unattended", "external_directory_write", "/outside/x.ts")).toBe("allow")

      yield* setGrant("ses_auto_unattended", {
        mode: "yolo",
        justification: "I would like to keep full access for this run",
        at: Date.now(),
      })
      expect(yield* verdict("ses_auto_unattended", "external_directory_write", "/outside/x.ts")).toBe("deny")

      const service = yield* PermissionV2.Service
      const exit = yield* service
        .assert({
          sessionID: SessionV2.ID.make("ses_auto_unattended"),
          action: "external_directory_write",
          resources: ["/outside/x.ts"],
        })
        .pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
      expect(error).toBeInstanceOf(PermissionV2.DeniedError)
      expect((error as PermissionV2.DeniedError).reason).toBe("unattended-confined")

      yield* clearGrants
      expect(yield* verdict("ses_auto_unattended", "external_directory_write", "/outside/x.ts")).toBe("allow")
    }),
  )

  it.effect("an UNREADABLE chain takes the same restrictive arm as an unattended one", () =>
    Effect.gen(function* () {
      yield* setup
      yield* insert({ id: "ses_auto_broken", permissionMode: "yolo", parentID: "ses_auto_missing" })

      yield* setGrant("ses_auto_broken", {
        mode: "yolo",
        justification: "keeping full access across the broken chain",
        at: Date.now(),
      })
      expect(yield* verdict("ses_auto_broken", "external_directory_write", "/outside/x.ts")).toBe("deny")

      yield* clearGrants
      expect(yield* verdict("ses_auto_broken", "external_directory_write", "/outside/x.ts")).toBe("allow")
    }),
  )
})
