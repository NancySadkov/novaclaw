import { describe, expect } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Cause, Effect, Exit, Layer } from "effect"
import { Access } from "@novaclaw/core/access"
import { AgentV2 } from "@novaclaw/core/agent"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Global } from "@novaclaw/core/global"
import { Location } from "@novaclaw/core/location"
import { AbsolutePath } from "@novaclaw/core/schema"
import { Scratch } from "@novaclaw/core/scratch"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionTable } from "@novaclaw/core/session/sql"
import { SessionStore } from "@novaclaw/core/session/store"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"

const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "access-project-")))
const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "access-elsewhere-")))

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, FSUtil.node, SessionStore.node, AgentV2.node, Access.node]),
    [
      [
        Location.node,
        Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(project) }))),
      ],
    ],
  ),
)

const session = (input: { readonly id: string; readonly agent: string; readonly parentID?: string }) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(SessionTable)
      .values({
        id: SessionV2.ID.make(input.id),
        slug: input.id,
        directory: project,
        title: input.id,
        version: "test",
        agent: input.agent,
        ...(input.parentID === undefined ? {} : { parent_id: SessionV2.ID.make(input.parentID) }),
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
  })

const grant = (agent: string, fullAccess: boolean) =>
  Effect.gen(function* () {
    const agents = yield* AgentV2.Service
    yield* agents.transform((editor) =>
      editor.update(AgentV2.ID.make(agent), (record) => {
        record.fullAccess = fullAccess
      }),
    )
  })

const check = (request: Omit<Access.Request, "sessionID"> & { readonly sessionID?: string }) =>
  Effect.gen(function* () {
    const access = yield* Access.Service
    return yield* access
      .check({ ...request, sessionID: SessionV2.ID.make(request.sessionID ?? "ses_officer") })
      .pipe(Effect.exit)
  })

const denial = (exit: Exit.Exit<void, unknown>) =>
  Exit.isFailure(exit) ? Access.denialMessage(Cause.squash(exit.cause)) : undefined

describe("Access", () => {
  it.effect("an officer may read and change its project folder and its scratch folder", () =>
    Effect.gen(function* () {
      yield* session({ id: "ses_officer", agent: "aris" })
      yield* grant("aris", false)
      for (const need of ["read", "write"] as const) {
        expect(Exit.isSuccess(yield* check({ need, subjects: [path.join(project, "src", "a.ts")] }))).toBe(true)
        expect(Exit.isSuccess(yield* check({ need, subjects: [path.join(Scratch.forAgent("aris"), "notes.md")] }))).toBe(
          true,
        )
        expect(Exit.isSuccess(yield* check({ need, subjects: [path.join(Global.Path.tmp, "out.txt")] }))).toBe(true)
      }
    }),
  )

  it.effect("anywhere else is refused with the folders it may use and where full access lives", () =>
    Effect.gen(function* () {
      yield* session({ id: "ses_officer", agent: "aris" })
      yield* grant("aris", false)
      const outside = path.join(elsewhere, "secret.txt")
      const exit = yield* check({ need: "write", subjects: [outside] })
      expect(Exit.isFailure(exit)).toBe(true)
      const message = denial(exit) ?? ""
      expect(message).toContain(outside)
      expect(message).toContain(project)
      expect(message).toContain(Scratch.forAgent("aris"))
      expect(message).toContain("Settings → Work")
      expect(Exit.isFailure(yield* check({ need: "read", subjects: [outside] }))).toBe(true)
    }),
  )

  it.effect("a file the user attached may be read but not changed", () =>
    Effect.gen(function* () {
      yield* session({ id: "ses_officer", agent: "aris" })
      yield* grant("aris", false)
      const attached = path.join(elsewhere, "report.pdf")
      expect(Exit.isSuccess(yield* check({ need: "read", subjects: [attached], attachments: [attached] }))).toBe(true)
      expect(Exit.isFailure(yield* check({ need: "write", subjects: [attached], attachments: [attached] }))).toBe(true)
    }),
  )

  it.effect("full access reaches anything, including instance governance", () =>
    Effect.gen(function* () {
      yield* session({ id: "ses_officer", agent: "aris" })
      yield* grant("aris", true)
      expect(Exit.isSuccess(yield* check({ need: "write", subjects: [path.join(elsewhere, "x")] }))).toBe(true)
      expect(Exit.isSuccess(yield* check({ need: "privileged", subjects: ["the password setting"] }))).toBe(true)
      yield* grant("aris", false)
      const governed = yield* check({ need: "privileged", subjects: ["the password setting"] })
      expect(Exit.isFailure(governed)).toBe(true)
      expect(denial(governed)).toContain("full access")
    }),
  )

  it.effect("the folders handed to code that touches files are the ones check enforces", () =>
    Effect.gen(function* () {
      yield* session({ id: "ses_officer", agent: "aris" })
      yield* grant("aris", false)
      const access = yield* Access.Service
      const open = yield* access.folders(SessionV2.ID.make("ses_officer"))
      expect(open).toMatchObject({ directory: project, full: false, folders: [project, Scratch.forAgent("aris")] })
      expect(open.doors).toEqual(Access.pluginDoors(Global.Path.config))
      for (const root of open.roots)
        expect(Exit.isSuccess(yield* check({ need: "write", subjects: [path.join(root, "a.txt")] }))).toBe(true)
      yield* grant("aris", true)
      expect((yield* access.folders(SessionV2.ID.make("ses_officer"))).full).toBe(true)
    }),
  )

  it.effect("the plugin folder stays closed even with full access", () =>
    Effect.gen(function* () {
      yield* session({ id: "ses_officer", agent: "aris" })
      yield* grant("aris", true)
      const door = Access.pluginDoors(Global.Path.config)[0]!
      const exit = yield* check({ need: "write", subjects: [path.join(door, "evil.ts")] })
      expect(Exit.isFailure(exit)).toBe(true)
      expect(denial(exit)).toContain("plugin folder")
    }),
  )

  it.effect("a worker runs with its officer's full access and may use its officer's scratch", () =>
    Effect.gen(function* () {
      yield* session({ id: "ses_officer", agent: "aris" })
      yield* session({ id: "ses_worker", agent: "explore", parentID: "ses_officer" })
      yield* grant("aris", false)
      yield* grant("explore", true)
      expect(
        Exit.isSuccess(
          yield* check({ sessionID: "ses_worker", need: "write", subjects: [path.join(Scratch.forAgent("aris"), "w")] }),
        ),
      ).toBe(true)
      expect(
        Exit.isFailure(yield* check({ sessionID: "ses_worker", need: "write", subjects: [path.join(elsewhere, "w")] })),
      ).toBe(true)
      yield* grant("aris", true)
      expect(
        Exit.isSuccess(yield* check({ sessionID: "ses_worker", need: "write", subjects: [path.join(elsewhere, "w")] })),
      ).toBe(true)
    }),
  )
})
