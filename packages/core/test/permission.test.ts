import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import nodePath from "node:path"
import { Effect, Layer } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { ownScratchGrants } from "@novaclaw/core/agent/scratch-grants"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Location } from "@novaclaw/core/location"
import { PermissionV2 } from "@novaclaw/core/permission"
import { Project } from "@novaclaw/core/project"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionAutoGrant } from "@novaclaw/core/session/auto-grant"
import { ASK_BEFORE_CHANGES_RULES, MODE_RULES } from "@novaclaw/core/session/config-resolve"
import { SessionTable } from "@novaclaw/core/session/sql"
import { Global } from "@novaclaw/core/global"
import { SessionEffectiveConfig } from "@novaclaw/core/session/effective-config"
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionRecordEvent } from "@novaclaw/schema/session-record-event"
import { SessionStatusEvent } from "@novaclaw/schema/session-status-event"
import { eq } from "drizzle-orm"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"
import { stripComments } from "./lib/source-scan"

const current = Layer.succeed(
  Location.Service,
  Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      FSUtil.node,
      SessionStore.node,
      SessionEffectiveConfig.node,
      AgentV2.node,
      PermissionV2.node,
    ]),
    [[Location.node, current]],
  ),
)

function setup(rules: PermissionV2.Ruleset = []) {
  return Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(SessionTable)
      .values({
        id: SessionV2.ID.make("ses_test"),
        slug: "test",
        directory: "/project",
        title: "test",
        version: "test",
        agent: "test",
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* setRules(rules)
  })
}

let currentRules: PermissionV2.Ruleset = []

function setRules(rules: PermissionV2.Ruleset) {
  return Effect.gen(function* () {
    currentRules = [...rules]
    const agents = yield* AgentV2.Service
    yield* agents.transform((editor) => {
      for (const id of fixtureAgents)
        editor.update(AgentV2.ID.make(id), (agent) => {
          agent.permissions = [...rules]
        })
    })
  })
}

const fixtureAgents = new Set<string>(["test"])

function insertSession(input: {
  readonly id: string
  readonly type?: "interactive" | "sub-agent" | "goal-oriented"
  readonly permissionMode?: "plan" | "ask" | "surgical" | "bypass" | "yolo"
  readonly parentID?: string
  readonly agent?: string
}) {
  return Effect.gen(function* () {
    const { db } = yield* Database.Service
    const agentID = input.agent ?? input.id
    fixtureAgents.add(agentID)
    yield* db
      .insert(SessionTable)
      .values({
        id: SessionV2.ID.make(input.id),
        slug: input.id,
        directory: "/project",
        title: input.id,
        version: "test",
        agent: input.agent ?? input.id,
        ...(input.type ? { type: input.type } : {}),
        ...(input.permissionMode ? { permission_mode: input.permissionMode } : {}),
        ...(input.parentID ? { parent_id: SessionV2.ID.make(input.parentID) } : {}),
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    const agents = yield* AgentV2.Service
    yield* agents.transform((editor) =>
      editor.update(AgentV2.ID.make(agentID), (agent) => {
        agent.permissions = [...currentRules]
      }),
    )
  })
}

function assertion(input: Partial<PermissionV2.AssertInput> = {}) {
  return {
    id: PermissionV2.ID.create("per_test"),
    sessionID: SessionV2.ID.make("ses_test"),
    action: "read",
    resources: ["src/index.ts"],
    ...input,
  } satisfies PermissionV2.AssertInput
}

const editingAnAttachment = (input: Partial<PermissionV2.AssertInput> = {}) =>
  assertion({
    action: "edit",
    resources: ["task.md"],
    targets: [{ resource: "task.md", canonical: "/project/task.md" }],
    attachmentPaths: ["/project/task.md"],
    ...input,
  })

describe("PermissionV2", () => {
  it.effect("returns the evaluated effect", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "read", resource: "*", effect: "allow" }])
      const service = yield* PermissionV2.Service
      expect(yield* service.ask(assertion())).toEqual({ id: PermissionV2.ID.create("per_test"), effect: "allow" })
      yield* setRules([{ action: "read", resource: "*", effect: "deny" }])
      expect(yield* service.ask(assertion())).toEqual({ id: PermissionV2.ID.create("per_test"), effect: "deny" })
      yield* setRules([])
      expect(yield* service.ask(assertion())).toEqual({ id: PermissionV2.ID.create("per_test"), effect: "deny" })
    }),
  )

  it.effect("honours a caller's minimum verdict without softening a denial", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "bash", resource: "*", effect: "allow" }])
      const service = yield* PermissionV2.Service
      expect(
        yield* service.ask(assertion({ action: "bash", resources: ["echo $(whoami)"], minimumEffect: "ask" })),
      ).toMatchObject({ effect: "deny" })
      yield* setRules([{ action: "bash", resource: "*", effect: "deny" }])
      expect(
        yield* service.ask(
          assertion({
            id: PermissionV2.ID.create("per_minimum_deny"),
            action: "bash",
            resources: ["echo $(whoami)"],
            minimumEffect: "ask",
          }),
        ),
      ).toMatchObject({ effect: "deny" })
    }),
  )

  it.effect("turns an unanswerable minimum ask into an unattended denial", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "bash", resource: "*", effect: "allow" }])
      const sessionID = SessionV2.ID.make("ses_unparseable_shell")
      yield* insertSession({ id: sessionID, type: "goal-oriented", permissionMode: "bypass" })
      expect(
        yield* (yield* PermissionV2.Service).ask(
          assertion({
            id: PermissionV2.ID.create("per_unparseable_shell"),
            sessionID,
            action: "bash",
            resources: ["echo $(whoami)"],
            minimumEffect: "ask",
          }),
        ),
      ).toMatchObject({ effect: "deny" })
    }),
  )

  it.effect("lets a whole-command alias deny a segment but never grant it", () =>
    Effect.gen(function* () {
      const service = yield* PermissionV2.Service
      yield* setup([
        { action: "chain-probe", resource: "git status && rm -rf build", effect: "deny" },
        { action: "chain-probe", resource: "git status", effect: "allow" },
      ])
      expect(
        yield* service.ask(
          assertion({
            action: "chain-probe",
            resources: ["git status"],
            denyAliases: ["git status && rm -rf build"],
          }),
        ),
      ).toMatchObject({ effect: "deny" })

      yield* setRules([
        { action: "chain-probe", resource: "git status && rm -rf build", effect: "allow" },
        { action: "chain-probe", resource: "git status", effect: "ask" },
      ])
      expect(
        yield* service.ask(
          assertion({
            id: PermissionV2.ID.create("per_alias_allow"),
            action: "chain-probe",
            resources: ["git status"],
            denyAliases: ["git status && rm -rf build"],
          }),
        ),
      ).toMatchObject({ effect: "deny" })
    }),
  )

  it.effect("evaluates against an explicit provider-turn agent", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "read", resource: "*", effect: "allow" }])
      const agents = yield* AgentV2.Service
      yield* agents.transform((editor) =>
        editor.update(AgentV2.ID.make("reviewer"), (agent) => {
          agent.permissions.push({ action: "read", resource: "*", effect: "deny" })
        }),
      )
      const service = yield* PermissionV2.Service

      expect(yield* service.ask(assertion())).toMatchObject({ effect: "allow" })
      expect(yield* service.ask(assertion({ agent: AgentV2.ID.make("reviewer") }))).toMatchObject({ effect: "deny" })
      yield* agents.transform((editor) =>
        editor.update(AgentV2.ID.make("reviewer"), (agent) => {
          agent.permissions = []
        }),
      )
      expect(yield* service.ask(assertion({ agent: AgentV2.ID.make("reviewer") }))).toMatchObject({ effect: "deny" })
    }),
  )

  it.effect("allows and denies from explicit rules without asking", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "read", resource: "*", effect: "allow" }])
      const service = yield* PermissionV2.Service
      yield* service.assert(assertion())
      yield* setRules([{ action: "read", resource: "*", effect: "deny" }])
      const denied = yield* service.assert(assertion()).pipe(Effect.flip)
      expect(denied).toBeInstanceOf(PermissionV2.DeniedError)
    }),
  )


  it.effect("NEGATIVE CONTROL: the same edit, one path away from the attachment, is not asked about", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "*", resource: "*", effect: "allow" }])
      const sessionID = SessionV2.ID.make("ses_attached_miss")
      yield* insertSession({ id: sessionID, type: "interactive", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      expect(
        yield* service.ask(
          editingAnAttachment({ sessionID, targets: [{ resource: "out/task.md", canonical: "/project/out/task.md" }] }),
        ),
      ).toMatchObject({ effect: "allow" })
      expect(yield* service.ask(editingAnAttachment({ sessionID, attachmentPaths: [] }))).toMatchObject({
        effect: "allow",
      })
    }),
  )

  it.effect("🔴 no saved answer releases attachment protection — the table is gone", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "*", resource: "*", effect: "allow" }])
      const sessionID = SessionV2.ID.make("ses_attached_saved")
      yield* insertSession({ id: sessionID, type: "interactive", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      expect(yield* service.ask(editingAnAttachment({ sessionID }))).toMatchObject({ effect: "deny" })
    }),
  )

  it.effect("an UNATTENDED root is DENIED with a named reason rather than parked on an ask nobody can answer", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "*", resource: "*", effect: "allow" }])
      const sessionID = SessionV2.ID.make("ses_attached_unattended")
      yield* insertSession({ id: sessionID, type: "goal-oriented", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      const exit = yield* service.assert(editingAnAttachment({ sessionID })).pipe(Effect.exit)
      expect(exit._tag).toBe("Failure")
      const error = yield* service.assert(editingAnAttachment({ sessionID })).pipe(Effect.flip)
      expect(error).toBeInstanceOf(PermissionV2.DeniedError)
      expect((error as PermissionV2.DeniedError).reason).toBe("attachment-protected")
      expect(PermissionV2.denialMessage(error)).toContain("NEW file")
    }),
  )

  it.effect("yolo stays the one deliberate way out, exactly as it is for the unattended stance", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "*", resource: "*", effect: "allow" }])
      const sessionID = SessionV2.ID.make("ses_attached_yolo")
      yield* insertSession({ id: sessionID, type: "interactive", permissionMode: "yolo" })
      const service = yield* PermissionV2.Service
      expect(yield* service.ask(editingAnAttachment({ sessionID }))).toMatchObject({ effect: "allow" })
    }),
  )

  it.effect("allows managed output reads without granting external directory access", () =>
    Effect.gen(function* () {
      yield* setup([
        { action: "*", resource: "*", effect: "deny" },
        { action: "read", resource: "*", effect: "allow" },
      ])
      const service = yield* PermissionV2.Service

      expect(yield* service.ask(assertion({ resources: ["tool_123"] }))).toMatchObject({ effect: "allow" })
      expect(
        yield* service.ask(assertion({ action: "external_directory", resources: ["/tmp/tool-output/*"] })),
      ).toMatchObject({ effect: "deny" })
    }),
  )

  it.effect("🔴 an omitted agent uses the DEFAULT OFFICER's permissions, not a posture's", () =>
    Effect.gen(function* () {
      yield* setup()
      const { db } = yield* Database.Service
      yield* db
        .update(SessionTable)
        .set({ agent: null })
        .where(eq(SessionTable.id, SessionV2.ID.make("ses_test")))
        .run()
        .pipe(Effect.orDie)
      const agents = yield* AgentV2.Service
      yield* agents.transform((editor) =>
        editor.update(AgentV2.DEFAULT_COLLEAGUE_ID, (agent) => {
          agent.permissions = [{ action: "todowrite", resource: "*", effect: "allow" }]
        }),
      )
      yield* agents.transform((editor) =>
        editor.update(AgentV2.BUILD_ID, (agent) => {
          agent.permissions = [{ action: "todowrite", resource: "*", effect: "deny" }]
        }),
      )

      const service = yield* PermissionV2.Service
      expect(yield* service.ask(assertion({ action: "todowrite", resources: ["*"] }))).toEqual({
        id: PermissionV2.ID.create("per_test"),
        effect: "allow",
      })
    }),
  )

  it.effect("denies omitted-agent permissions when no primary default agent exists", () =>
    Effect.gen(function* () {
      yield* setup()
      const { db } = yield* Database.Service
      yield* db
        .update(SessionTable)
        .set({ agent: null })
        .where(eq(SessionTable.id, SessionV2.ID.make("ses_test")))
        .run()
        .pipe(Effect.orDie)
      const agents = yield* AgentV2.Service
      yield* agents.transform((editor) => {
        editor.remove(AgentV2.ID.make("test"))
        editor.remove(AgentV2.ID.make("build"))
      })

      const service = yield* PermissionV2.Service
      expect(yield* service.ask(assertion())).toEqual({ id: PermissionV2.ID.create("per_test"), effect: "deny" })
    }),
  )

  it.effect("ask-mode consent wraps configured bash allows (a configured allow-all never runs bash silently)", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "*", resource: "*", effect: "allow" }])
      yield* insertSession({ id: "ses_ask_mode", permissionMode: "ask" })
      const service = yield* PermissionV2.Service
      const bash = assertion({
        sessionID: SessionV2.ID.make("ses_ask_mode"),
        action: "bash",
        resources: ["pwd"],
      })
      expect(yield* service.ask(bash)).toEqual({ id: PermissionV2.ID.create("per_test"), effect: "deny" })
    }),
  )

  // 🗑️ Deleted 2026-09-18: "uses saved bash approvals..." and "stores and removes saved resources
  // for a project". Both exercised the durable saved-grant table and its `permission.saved.*` routes,
  // which are gone with the rest of the consent machinery; a grant is a standing rule now, proven by
  // the agent/instance-ruleset tests above.
})

describe("PermissionV2 — the surgical / ask switches", () => {
  const buildAgent: PermissionV2.Ruleset = [{ action: "*", resource: "*", effect: "allow" }]
  const on = (feature: "surgicalEdits" | "askBeforeChanges", id: string) =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* db
        .update(SessionTable)
        .set(feature === "surgicalEdits" ? { surgical_edits: true } : { ask_before_changes: true })
        .where(eq(SessionTable.id, SessionV2.ID.make(id)))
        .run()
        .pipe(Effect.orDie)
    })

  it.effect("both default OFF under Build — a whole-file write and a shell command just run", () =>
    Effect.gen(function* () {
      yield* setup(buildAgent)
      yield* insertSession({ id: "ses_build", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      const sessionID = SessionV2.ID.make("ses_build")
      for (const rule of ASK_BEFORE_CHANGES_RULES)
        expect(
          yield* service.ask(assertion({ sessionID, action: rule.action, resources: ["src/a.ts"] })),
        ).toMatchObject({ effect: "allow" })
    }),
  )

  it.effect("surgicalEdits ON denies a whole-file write but leaves edit/create alone", () =>
    Effect.gen(function* () {
      yield* setup(buildAgent)
      yield* insertSession({ id: "ses_surgical", permissionMode: "bypass" })
      yield* on("surgicalEdits", "ses_surgical")
      const service = yield* PermissionV2.Service
      const sessionID = SessionV2.ID.make("ses_surgical")
      expect(yield* service.ask(assertion({ sessionID, action: "write", resources: ["src/a.ts"] }))).toMatchObject({
        effect: "deny",
      })
      for (const action of ["edit", "create"])
        expect(yield* service.ask(assertion({ sessionID, action, resources: ["src/a.ts"] }))).toMatchObject({
          effect: "allow",
        })
    }),
  )

  it.effect("askBeforeChanges ON turns Build's silent allows into consent, including bash", () =>
    Effect.gen(function* () {
      yield* setup(buildAgent)
      yield* insertSession({ id: "ses_ask_sw", permissionMode: "bypass" })
      yield* on("askBeforeChanges", "ses_ask_sw")
      const service = yield* PermissionV2.Service
      const sessionID = SessionV2.ID.make("ses_ask_sw")
      expect(ASK_BEFORE_CHANGES_RULES.length).toBeGreaterThan(0)
      for (const rule of ASK_BEFORE_CHANGES_RULES)
        expect(
          yield* service.ask(
            assertion({
              id: PermissionV2.ID.create(`per_${rule.action}`),
              sessionID,
              action: rule.action,
              resources: ["src/a.ts"],
            }),
          ),
        ).toMatchObject({ effect: "deny" })
      expect(ASK_BEFORE_CHANGES_RULES.map((rule) => rule.action)).toContain("bash")
      expect(yield* service.ask(assertion({ sessionID, action: "read", resources: ["src/a.ts"] }))).toMatchObject({
        effect: "allow",
      })
    }),
  )

  it.effect("askBeforeChanges asks before quality_provision's verify command — why the tool asserts `bash`", () =>
    Effect.gen(function* () {
      yield* setup(buildAgent)
      yield* insertSession({ id: "ses_ask_prov", permissionMode: "bypass" })
      yield* on("askBeforeChanges", "ses_ask_prov")
      const service = yield* PermissionV2.Service
      const sessionID = SessionV2.ID.make("ses_ask_prov")
      const command = "bun test"
      expect(
        yield* service.ask(
          assertion({
            id: PermissionV2.ID.create("per_prov_bash"),
            sessionID,
            action: "bash",
            resources: [command],
            save: [command],
          }),
        ),
      ).toMatchObject({ effect: "deny" })
      expect(
        yield* service.ask(
          assertion({
            id: PermissionV2.ID.create("per_prov_only"),
            sessionID,
            action: "provision",
            resources: [`test: ${command}`],
            save: ["*"],
          }),
        ),
      ).toMatchObject({ effect: "allow" })
    }),
  )

  it.effect("Analyze is read-only, EXCEPT it may still write its report into the temp dir", () =>
    Effect.gen(function* () {
      yield* setup(buildAgent)
      yield* insertSession({ id: "ses_analyze", permissionMode: "plan" })
      const service = yield* PermissionV2.Service
      const sessionID = SessionV2.ID.make("ses_analyze")
      for (const action of ["edit", "write", "create", "trash"])
        expect(yield* service.ask(assertion({ sessionID, action, resources: ["src/a.ts"] }))).toMatchObject({
          effect: "deny",
        })
      const report = `${Global.Path.tmp.replaceAll("\\", "/")}/report.md`
      for (const action of ["create", "write"])
        expect(yield* service.ask(assertion({ sessionID, action, resources: [report] }))).toMatchObject({
          effect: "allow",
        })
    }),
  )

  it.effect("Analyze denies execution, and a standing allow-always cannot soften it", () =>
    Effect.gen(function* () {
      yield* setup(buildAgent)
      yield* insertSession({ id: "ses_analyze_exec", permissionMode: "plan" })
      const service = yield* PermissionV2.Service
      const sessionID = SessionV2.ID.make("ses_analyze_exec")

      for (const action of ["bash", "js"]) {
        const input = assertion({ sessionID, action, resources: ["rm -rf /"], save: ["*"] })
        expect(yield* service.ask(input)).toMatchObject({ effect: "deny" })
        const error = yield* service.assert(input).pipe(Effect.flip)
        expect(error).toBeInstanceOf(PermissionV2.DeniedError)
      }
    }),
  )

  it.effect("Analyze denies `provision` and `revert` — and the report carve-out does not exempt them", () =>
    Effect.gen(function* () {
      yield* setup(buildAgent)
      yield* insertSession({ id: "ses_analyze_mutate", permissionMode: "plan" })
      const service = yield* PermissionV2.Service
      const sessionID = SessionV2.ID.make("ses_analyze_mutate")
      const report = `${Global.Path.tmp.replaceAll("\\", "/")}/report.md`

      for (const [action, resource] of [
        ["provision", "test: rm -rf /"],
        ["revert", "src/a.ts"],
        ["provision", report],
        ["revert", report],
      ] as const) {
        const input = assertion({ sessionID, action, resources: [resource], save: ["*"] })
        expect(yield* service.ask(input)).toMatchObject({ effect: "deny" })
        const error = yield* service.assert(input).pipe(Effect.flip)
        expect(error).toBeInstanceOf(PermissionV2.DeniedError)
      }
    }),
  )
})

describe("PermissionV2 — unattended confinement stance", () => {
  const buildAgentRules: PermissionV2.Ruleset = [
    { action: "*", resource: "*", effect: "allow" },
    { action: "external_directory_write", resource: "*", effect: "ask" },
  ]
  const outside = (input: Partial<PermissionV2.AssertInput> = {}) =>
    assertion({
      action: "external_directory_write",
      resources: ["C:/elsewhere/*"],
      save: ["C:/elsewhere/*"],
      ...input,
    })
  const workspace = "C:/scratch/daedalus/*"
  const namedWorkspaceRules: PermissionV2.Ruleset = ownScratchGrants(buildAgentRules, {
    root: "C:/scratch",
    own: "C:/scratch/daedalus",
  })
  const inWorkspace = (input: Partial<PermissionV2.AssertInput> = {}) =>
    assertion({
      action: "external_directory_write",
      resources: ["C:/scratch/daedalus/verify_77d10.py"],
      save: [workspace],
      ...input,
    })

  it.effect("an out-of-folder write is DENIED OUTRIGHT for an unattended session — no pending ask", () =>
    Effect.gen(function* () {
      yield* setup(buildAgentRules)
      yield* insertSession({ id: "ses_cron", type: "goal-oriented", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service

      const input = outside({ sessionID: SessionV2.ID.make("ses_cron") })
      expect(yield* service.ask(input)).toMatchObject({ effect: "deny" })
      const error = yield* service.assert(input).pipe(Effect.flip)
      expect(error).toBeInstanceOf(PermissionV2.DeniedError)
      expect((error as PermissionV2.DeniedError).reason).toBe("unattended-confined")

      const message = PermissionV2.denialMessage(error)!
      expect(message).toContain("UNATTENDED")
      expect(message).toContain("waiting or retrying will change nothing")
      expect(message).not.toContain("ask the user")
    }),
  )

  it.effect("the identical request on an INTERACTIVE session still asks (attended path untouched)", () =>
    Effect.gen(function* () {
      yield* setup(buildAgentRules)
      yield* insertSession({ id: "ses_chat", type: "interactive", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      expect(yield* service.ask(outside({ sessionID: SessionV2.ID.make("ses_chat") }))).toMatchObject({
        effect: "deny",
      })
      const attended = yield* service.assert(outside({ sessionID: SessionV2.ID.make("ses_chat") })).pipe(Effect.flip)
      expect((attended as PermissionV2.DeniedError).reason).toBe("ask-removed")
    }),
  )

  it.effect("a chain that dangles at a MISSING parent is confined, and the denial names the real fault", () =>
    Effect.gen(function* () {
      yield* setup(buildAgentRules)
      yield* insertSession({ id: "ses_orphan", type: "sub-agent", permissionMode: "bypass", parentID: "ses_ghost" })
      const service = yield* PermissionV2.Service
      const input = outside({ sessionID: SessionV2.ID.make("ses_orphan") })

      expect(yield* service.ask(input)).toMatchObject({ effect: "deny" })
      const error = yield* service.assert(input).pipe(Effect.flip)
      expect(error).toBeInstanceOf(PermissionV2.DeniedError)
      expect((error as PermissionV2.DeniedError).reason).toBe("chain-unreadable")

      const message = PermissionV2.denialMessage(error)!
      expect(message).toContain("parent chain could not be read")
      expect(message).toContain("no user reply can unblock it")
      expect(message).not.toContain("ask the user")
      expect(message).not.toContain("this is an UNATTENDED session")
    }),
  )

  it.effect("NEGATIVE CONTROL: give the orphan its parent back and the identical request ASKS again", () =>
    Effect.gen(function* () {
      yield* setup(buildAgentRules)
      yield* insertSession({ id: "ses_ghost", type: "interactive", permissionMode: "bypass" })
      yield* insertSession({ id: "ses_orphan", type: "sub-agent", permissionMode: "bypass", parentID: "ses_ghost" })
      const service = yield* PermissionV2.Service
      expect(yield* service.ask(outside({ sessionID: SessionV2.ID.make("ses_orphan") }))).toMatchObject({
        effect: "deny",
      })
      const restored = yield* service.assert(outside({ sessionID: SessionV2.ID.make("ses_orphan") })).pipe(Effect.flip)
      expect((restored as PermissionV2.DeniedError).reason).toBe("ask-removed")
    }),
  )

  it.effect("a CYCLIC chain is confined too — it used to answer 'interactive' and run raw", () =>
    Effect.gen(function* () {
      yield* setup(buildAgentRules)
      yield* insertSession({ id: "ses_a", type: "goal-oriented", permissionMode: "bypass", parentID: "ses_b" })
      yield* insertSession({ id: "ses_b", type: "goal-oriented", permissionMode: "bypass", parentID: "ses_a" })
      const service = yield* PermissionV2.Service
      const error = yield* service.assert(outside({ sessionID: SessionV2.ID.make("ses_a") })).pipe(Effect.flip)
      expect((error as PermissionV2.DeniedError).reason).toBe("chain-unreadable")
    }),
  )

  it.effect("a permission asserted for a session that does not exist fails NotFound, not allow", () =>
    Effect.gen(function* () {
      yield* setup(buildAgentRules)
      const service = yield* PermissionV2.Service
      const error = yield* service
        .assert(outside({ sessionID: SessionV2.ID.make("ses_nonexistent") }))
        .pipe(Effect.flip)
      expect(error).toBeInstanceOf(SessionV2.NotFoundError)
    }),
  )

  it.effect("the out-of-folder READ class is allowed in every mode, attended or unattended", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "external_directory_write", resource: "*", effect: "ask" }])
      const service = yield* PermissionV2.Service
      const cases = [
        ["plan", "interactive"],
        ["ask", "sub-agent"],
        ["surgical", "goal-oriented"],
        ["bypass", "goal-oriented"],
        ["yolo", "goal-oriented"],
      ] as const
      for (const [permissionMode, type] of cases) {
        const id = `ses_read_${permissionMode}`
        yield* insertSession({ id, type, permissionMode })
        expect(
          yield* service.ask(outside({ sessionID: SessionV2.ID.make(id), action: "external_directory_read" })),
        ).toMatchObject({ effect: "allow" })
      }
    }),
  )

  it.effect("an explicit authored deny can still narrow a particular external read", () =>
    Effect.gen(function* () {
      yield* setup([
        { action: "external_directory_read", resource: "C:/private/*", effect: "deny" },
        { action: "external_directory_write", resource: "*", effect: "ask" },
      ])
      yield* insertSession({ id: "ses_chat", type: "interactive", permissionMode: "yolo" })
      const service = yield* PermissionV2.Service
      expect(
        yield* service.ask(
          assertion({
            sessionID: SessionV2.ID.make("ses_chat"),
            action: "external_directory_read",
            resources: ["C:/private/*"],
          }),
        ),
      ).toMatchObject({ effect: "deny" })
    }),
  )

  it.effect("IN-folder work is untouched: the session still creates/edits/reads inside its own folder", () =>
    Effect.gen(function* () {
      yield* setup(buildAgentRules)
      yield* insertSession({ id: "ses_cron", type: "goal-oriented", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      const session = SessionV2.ID.make("ses_cron")
      for (const action of ["create", "write", "edit", "read", "trash"])
        expect(
          yield* service.ask(assertion({ sessionID: session, action, resources: ["out/report.md"] })),
        ).toMatchObject({ effect: "allow" })
    }),
  )

  it.effect("a standing allow cannot buy its way out (the stance is a HARD deny)", () =>
    Effect.gen(function* () {
      yield* setup([
        ...buildAgentRules,
        { action: "external_directory_write", resource: "*", effect: "allow" as const },
      ])
      yield* insertSession({ id: "ses_cron", type: "goal-oriented", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      expect(yield* service.ask(outside({ sessionID: SessionV2.ID.make("ses_cron") }))).toMatchObject({
        effect: "deny",
      })
    }),
  )

  it.effect("an UNATTENDED root MAY write a workspace its floor NAMED — scratch survives the stance", () =>
    Effect.gen(function* () {
      yield* setup(namedWorkspaceRules)
      yield* insertSession({ id: "ses_daedalus", type: "goal-oriented", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      const sessionID = SessionV2.ID.make("ses_daedalus")
      expect(yield* service.ask(inWorkspace({ sessionID }))).toMatchObject({ effect: "allow" })
      yield* service.assert(inWorkspace({ sessionID }))
      yield* service.assert(inWorkspace({ sessionID, resources: ["C:/scratch/daedalus"] }))
      const error = yield* service.assert(outside({ sessionID })).pipe(Effect.flip)
      expect(error).toBeInstanceOf(PermissionV2.DeniedError)
      expect((error as PermissionV2.DeniedError).reason).toBe("unattended-confined")
    }),
  )

  it.effect("a NAMED workspace does not reopen Analyze — plan still denies it", () =>
    Effect.gen(function* () {
      yield* setup(namedWorkspaceRules)
      yield* insertSession({ id: "ses_plan_ws", type: "goal-oriented", permissionMode: "plan" })
      const service = yield* PermissionV2.Service
      const error = yield* service
        .assert(inWorkspace({ sessionID: SessionV2.ID.make("ses_plan_ws") }))
        .pipe(Effect.flip)
      expect(error).toBeInstanceOf(PermissionV2.DeniedError)
      expect((error as PermissionV2.DeniedError).reason).toBeUndefined()
    }),
  )

  it.effect("a spawned child cannot escalate out of the stance (root type wins, yolo is clamped)", () =>
    Effect.gen(function* () {
      yield* setup(buildAgentRules)
      yield* insertSession({ id: "ses_root", type: "goal-oriented", permissionMode: "bypass" })
      yield* insertSession({
        id: "ses_kid",
        parentID: "ses_root",
        type: "interactive", // claims attendance…
        permissionMode: "yolo", // …and bids for the exit
      })
      const service = yield* PermissionV2.Service
      expect(yield* service.ask(outside({ sessionID: SessionV2.ID.make("ses_kid") }))).toMatchObject({
        effect: "deny",
      })
    }),
  )

  it.effect("a ROOT that deliberately chooses yolo opts its whole subtree out of the stance", () =>
    Effect.gen(function* () {
      yield* setup(buildAgentRules)
      yield* insertSession({ id: "ses_root", type: "goal-oriented", permissionMode: "yolo" })
      yield* insertSession({ id: "ses_kid", parentID: "ses_root" })
      const service = yield* PermissionV2.Service
      expect(yield* service.ask(outside({ sessionID: SessionV2.ID.make("ses_root") }))).toMatchObject({
        effect: "allow",
      })
      expect(yield* service.ask(outside({ sessionID: SessionV2.ID.make("ses_kid") }))).toMatchObject({
        effect: "allow",
      })
    }),
  )

  it.effect("an agent-level deny still wins, and keeps the generic (untagged) wording", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "*", resource: "*", effect: "deny" }])
      yield* insertSession({ id: "ses_cron", type: "goal-oriented", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      const error = yield* service
        .assert(assertion({ sessionID: SessionV2.ID.make("ses_cron"), action: "write", resources: ["src/x.ts"] }))
        .pipe(Effect.flip)
      expect(error).toBeInstanceOf(PermissionV2.DeniedError)
      expect((error as PermissionV2.DeniedError).reason).toBeUndefined()
    }),
  )
})

describe("PermissionV2 — an unattended ask denies FAST", () => {
  const b4cBaseline: PermissionV2.Ruleset = [
    ...PermissionV2.AMBIENT_SAFE_BASELINE,
    { action: "external_directory_write", resource: "*", effect: "ask" },
  ]

  const namedByBaseline = new Set(PermissionV2.AMBIENT_SAFE_BASELINE.map((rule) => rule.action))
  const namedByMode = new Set(Object.values(MODE_RULES).flatMap((rules) => rules.map((rule) => rule.action)))
  const FALL_THROUGH =
    ["spawn", "skill", "kb", "define_tool", "websearch"].find(
      (action) => !namedByBaseline.has(action) && !namedByMode.has(action),
    ) ?? "spawn"
  const FALL_THROUGH_RESOURCE = "research-subagent"

  const gated = (input: Partial<PermissionV2.AssertInput> = {}) =>
    assertion({ action: FALL_THROUGH, resources: [FALL_THROUGH_RESOURCE], save: ["*"], ...input })

  test("the subject of this block really does fall through — otherwise every test below is vacuous", () => {
    expect(
      { action: FALL_THROUGH, byBaseline: namedByBaseline.has(FALL_THROUGH), byMode: namedByMode.has(FALL_THROUGH) },
      "no candidate action falls through any more — pick one that does, or this whole describe is vacuous",
    ).toEqual({ action: FALL_THROUGH, byBaseline: false, byMode: false })
  })

  const denialFor = (service: PermissionV2.Interface, input: PermissionV2.AssertInput) =>
    Effect.gen(function* () {
      expect(yield* service.ask(input)).toMatchObject({ effect: "deny" })
      const error = yield* service.assert(input).pipe(Effect.flip)
      expect(error).toBeInstanceOf(PermissionV2.DeniedError)
      return error as PermissionV2.DeniedError
    })

  it.effect("`bash` is ALLOWED for an unattended root under the DEFAULT mode (owner 2026-07-30)", () =>
    Effect.gen(function* () {
      yield* setup(b4cBaseline)
      yield* insertSession({ id: "ses_cron", type: "goal-oriented", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      const input = assertion({
        sessionID: SessionV2.ID.make("ses_cron"),
        action: "bash",
        resources: ["pwd"],
        save: ["pwd"],
      })
      expect(yield* service.ask(input)).toMatchObject({ effect: "allow" })
      yield* service.assert(input)
    }),
  )

  it.effect("a fall-through action is DENIED with a named reason for an unattended root — nothing parked", () =>
    Effect.gen(function* () {
      yield* setup(b4cBaseline)
      yield* insertSession({ id: "ses_cron", type: "goal-oriented", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      const error = yield* denialFor(service, gated({ sessionID: SessionV2.ID.make("ses_cron") }))
      expect(error.reason).toBe("unattended-unanswerable")

      const message = PermissionV2.denialMessage(error)!
      expect(message).toContain(FALL_THROUGH)
      expect(message).toContain(FALL_THROUGH_RESOURCE)
      expect(message).toContain("UNATTENDED")
      expect(message).toContain("will change nothing")
      expect(message).toContain(PermissionV2.GRANT_IN_ADVANCE.sentence)
      expect(message).not.toContain("ask the user")
      expect(message).not.toContain("unknown")
    }),
  )

  it.effect("NEGATIVE CONTROL: the identical request on an INTERACTIVE root still ASKS", () =>
    Effect.gen(function* () {
      yield* setup(b4cBaseline)
      yield* insertSession({ id: "ses_chat", type: "interactive", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      expect(yield* service.ask(gated({ sessionID: SessionV2.ID.make("ses_chat") }))).toMatchObject({
        effect: "deny",
      })
      const attended = yield* service.assert(gated({ sessionID: SessionV2.ID.make("ses_chat") })).pipe(Effect.flip)
      expect((attended as PermissionV2.DeniedError).reason).toBe("ask-removed")
    }),
  )

  it.effect("the ad-hoc tool name no overlay can mention is refused the same way", () =>
    Effect.gen(function* () {
      yield* setup(b4cBaseline)
      yield* insertSession({ id: "ses_cron", type: "goal-oriented", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      const error = yield* denialFor(
        service,
        gated({ sessionID: SessionV2.ID.make("ses_cron"), action: "my_deploy_tool", resources: ["anything"] }),
      )
      expect(error.reason).toBe("unattended-unanswerable")
      expect(PermissionV2.denialMessage(error)!).toContain("my_deploy_tool")
    }),
  )

  it.effect("an UNREADABLE chain gets the honestly-attributed twin, not the unattended claim", () =>
    Effect.gen(function* () {
      yield* setup(b4cBaseline)
      yield* insertSession({ id: "ses_orphan", type: "sub-agent", permissionMode: "bypass", parentID: "ses_ghost" })
      const service = yield* PermissionV2.Service
      const error = yield* denialFor(service, gated({ sessionID: SessionV2.ID.make("ses_orphan") }))
      expect(error.reason).toBe("unanswerable-chain-unreadable")

      const message = PermissionV2.denialMessage(error)!
      expect(message).toContain(FALL_THROUGH)
      expect(message).toContain("parent chain could not be read")
      expect(message).toContain("no user reply can unblock it")
      expect(message).not.toContain("this is an UNATTENDED session")
      expect(message).not.toContain("ask the user")
      expect(message).not.toContain("inside this session's folder")
    }),
  )

  it.effect("NEGATIVE CONTROL: give the orphan its parent back and the reason becomes the unattended one", () =>
    Effect.gen(function* () {
      yield* setup(b4cBaseline)
      yield* insertSession({ id: "ses_ghost", type: "goal-oriented", permissionMode: "bypass" })
      yield* insertSession({ id: "ses_orphan", type: "sub-agent", permissionMode: "bypass", parentID: "ses_ghost" })
      const service = yield* PermissionV2.Service
      const error = yield* denialFor(service, gated({ sessionID: SessionV2.ID.make("ses_orphan") }))
      expect(error.reason).toBe("unattended-unanswerable")
    }),
  )

  it.effect("an agent-level allow DOES unblock it — the path the denial text names", () =>
    Effect.gen(function* () {
      yield* setup([...b4cBaseline, { action: FALL_THROUGH, resource: "*", effect: "allow" }])
      yield* insertSession({ id: "ses_cron", type: "goal-oriented", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      expect(yield* service.ask(gated({ sessionID: SessionV2.ID.make("ses_cron") }))).toMatchObject({
        effect: "allow",
      })
    }),
  )

  it.effect("it converts a VERDICT, never a grant: an unattended run's permitted work is untouched", () =>
    Effect.gen(function* () {
      yield* setup(b4cBaseline)
      yield* insertSession({ id: "ses_cron", type: "goal-oriented", permissionMode: "bypass" })
      const service = yield* PermissionV2.Service
      const sessionID = SessionV2.ID.make("ses_cron")
      for (const rule of PermissionV2.AMBIENT_SAFE_BASELINE)
        expect({
          action: rule.action,
          ...(yield* service.ask(assertion({ sessionID, action: rule.action, resources: ["src/a.ts"] }))),
        }).toMatchObject({ action: rule.action, effect: "allow" })
      for (const action of ["edit", "write", "create", "trash", "bash"])
        expect({
          action,
          ...(yield* service.ask(assertion({ sessionID, action, resources: ["src/a.ts"] }))),
        }).toMatchObject({ action, effect: "allow" })
      expect(
        yield* service.ask(
          assertion({ sessionID, action: "external_directory_read", resources: ["C:/soft/w64devkit/*"] }),
        ),
      ).toMatchObject({ effect: "allow" })
    }),
  )

  it.effect("`yolo` is NOT an exit from this arm — a mode cannot conjure an operator", () =>
    Effect.gen(function* () {
      yield* setup(b4cBaseline)
      yield* insertSession({ id: "ses_yolo", type: "goal-oriented", permissionMode: "yolo" })
      const service = yield* PermissionV2.Service
      const sessionID = SessionV2.ID.make("ses_yolo")
      const error = yield* denialFor(service, gated({ sessionID }))
      expect(error.reason).toBe("unattended-unanswerable")
      for (const action of ["external_directory_read", "external_directory_write"])
        expect(
          yield* service.ask(assertion({ sessionID, action, resources: ["C:/elsewhere/*"], save: ["*"] })),
        ).toMatchObject({ effect: "allow" })
    }),
  )
})

describe("quality_provision asserts the action it actually performs", () => {
  const TOOL = nodePath.join(import.meta.dir, "..", "src", "tool", "quality-provision.ts")
  const source = stripComments(fs.readFileSync(TOOL, "utf8"))

  const SPAWNS = /ChildProcess\.make\(command\b/
  const ASSERTS_BASH = /action:\s*"bash",\s*resources:\s*\[command\]/
  const ASSERTS_PROVISION = /action:\s*"provision"/

  test("it still runs candidate commands on the host — the guard has something to guard", () => {
    expect(source).toMatch(SPAWNS)
  })

  test("the command it runs is gated by a `bash` assert on that same command", () => {
    expect(source).toMatch(ASSERTS_BASH)
    expect(source).toMatch(/save:\s*\[command\]/)
  })

  test("the `provision` assert STAYS — it gates the settings write, not the execution", () => {
    expect(source).toMatch(ASSERTS_PROVISION)
    expect(source).toMatch(/qualityConfig:\s*\{/)
    expect(source).toMatch(/agents\.setLayers\(officerID,/)
  })

  test("NEGATIVE CONTROL: the file as it shipped passes the old checks and fails the new one", () => {
    const preFix = `
      yield* permission.assert({ action: "provision", resources: candidates.map(f), save: ["*"] })
      const run = yield* appProcess.run(ChildProcess.make(command, [], { cwd: directory, shell }))
    `
    expect(preFix).toMatch(SPAWNS)
    expect(preFix).toMatch(ASSERTS_PROVISION)
    expect(preFix).not.toMatch(ASSERTS_BASH)
    expect(stripComments(`// one day: action: "bash", resources: [command]\n`)).not.toMatch(ASSERTS_BASH)
  })
})
