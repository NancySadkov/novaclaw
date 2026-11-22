import { describe, expect, test } from "bun:test"
import { Effect, Exit, Scope } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { Location } from "@novaclaw/core/location"
import { AgentPlugin } from "@novaclaw/core/plugin/agent"
import { AbsolutePath } from "@novaclaw/core/schema"
import { ColleagueTool } from "@novaclaw/core/tool/colleague"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"
import { agentHost, host } from "./plugin/host"

const it = testEffect(AppNodeBuilder.build(AgentV2.node))

describe("AgentV2", () => {
  test("Chat and Human cannot inherit an autonomous operation mode", () => {
    expect(AgentV2.operationModeOf({ kind: "agent", operationMode: "unattended" })).toBe("unattended")
    expect(AgentV2.operationModeOf({ kind: "chat", operationMode: "unattended" })).toBe("interactive")
    expect(AgentV2.operationModeOf({ kind: "human", operationMode: "unattended" })).toBe("interactive")
    expect(AgentV2.operationModeOf({ kind: "agent" })).toBeUndefined()
  })
  it.effect("starts without agents", () =>
    Effect.gen(function* () {
      const agent = yield* AgentV2.Service

      expect(yield* agent.all()).toEqual([])
      expect(yield* agent.get(AgentV2.ID.make("build"))).toBeUndefined()
    }),
  )

  it.effect("materializes replayable agent transforms", () =>
    Effect.gen(function* () {
      const agent = yield* AgentV2.Service
      const id = AgentV2.ID.make("reviewer")
      yield* agent.transform((editor) =>
        editor.update(id, (info) => {
          info.description = "Reviews code"
          info.mode = "subagent"
        }),
      )

      expect(yield* agent.get(id)).toMatchObject({ id, description: "Reviews code", mode: "subagent" })
      expect((yield* agent.all()).map((info) => info.id)).toEqual([id])
    }),
  )

  it.effect("rebuilds state when a transform is replaced", () =>
    Effect.gen(function* () {
      const agent = yield* AgentV2.Service
      const id = AgentV2.ID.make("reviewer")
      let description = "Old description"
      let hidden = true
      yield* agent.transform((editor) =>
        editor.update(id, (info) => {
          info.description = description
          info.hidden = hidden
        }),
      )
      description = "New description"
      hidden = false
      yield* agent.reload()

      expect(yield* agent.get(id)).toMatchObject({ description: "New description", hidden: false })
    }),
  )

  it.effect("removes a transform when its scope closes", () =>
    Effect.gen(function* () {
      const agent = yield* AgentV2.Service
      const id = AgentV2.ID.make("scoped")
      const scope = yield* Scope.make()
      yield* agent.transform((editor) => editor.update(id, () => {})).pipe(Scope.provide(scope))
      expect(yield* agent.get(id)).toBeDefined()

      yield* Scope.close(scope, Exit.void)
      expect(yield* agent.get(id)).toBeUndefined()
    }),
  )

  it.effect("applies direct agent updates", () =>
    Effect.gen(function* () {
      const agent = yield* AgentV2.Service
      const id = AgentV2.ID.make("build")

      yield* agent.transform((editor) =>
        editor.update(id, (info) => {
          info.mode = "primary"
          info.hidden = true
        }),
      )

      expect(yield* agent.get(id)).toMatchObject({ id, mode: "primary", hidden: true })
    }),
  )

  it.effect("creates agents with runtime defaults and supports direct removal", () =>
    Effect.gen(function* () {
      const agent = yield* AgentV2.Service
      const id = AgentV2.ID.make("custom")

      yield* agent.transform((editor) => editor.update(id, () => {}))
      expect(yield* agent.get(id)).toEqual(AgentV2.Info.empty(id))

      yield* agent.transform((editor) => editor.remove(id))
      expect(yield* agent.get(id)).toBeUndefined()
    }),
  )

  it.effect("does not ambiently opt built-in agents into bash", () =>
    Effect.gen(function* () {
      const agent = yield* AgentV2.Service
      yield* AgentPlugin.Plugin.effect(
        host({
          agent: agentHost(agent),
        }),
      ).pipe(
        Effect.provideService(
          Location.Service,
          Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
        ),
      )

      const agents = yield* agent.all()
      expect(agents.map((item) => String(item.id)).sort()).toEqual([
        "nova",
        "owner",
        // "compaction" left on 2026-10-10 (`e8b4da8be`, owner directive): same-session compaction
        // appends the summarization operation to the OFFICER'S OWN request instead of running a
        // separate hidden service agent, so there is no such colleague any more — the id survives
        // only as a message type and a scheduler task. Not asserted back in.
        // "build" and "plan" left on 2026-09-27 when the anonymous agents were RETIRED (owner: "get
        // completely rid of build and plan both as colleagues and as machinery - we have completely
        // retired the anonymous agents. So they are not just ghosts polluting NovaClaw"). They were
        // permission modes wearing an agent's shape, and permissionMode: "plan" - the live read-only
        // mode - was never one of them. Not asserted back in: a retirement that a test can undo is
        // not a retirement.
        // "researcher" left on 2026-09-07 (`8634e2481`) when the Research Officer moved out of this
        // plugin roster into the seeded officers (`agent-config-seed.ts`). Not asserted back in: an
        // instance with no seed row has no researcher, and a built-in roster must not read seed state.
        // "summary"/"title" left on 2026-09-21 (`ba3fce31f`) — two prompt strings that never spoke to
        // anyone, retired to internal machinery. Both removals are why the set is pinned by name.
      ])
      expect(agents.find((item) => item.id === AgentV2.NOVA_ID)?.avatar).toBeUndefined()
      expect(agents.some((item) => item.service === true)).toBe(false)
      expect(AgentV2.directReports(AgentV2.NOVA_ID, agents)).toEqual([])
      expect(agents.find((item) => item.id === AgentV2.NOVA_ID)?.fullAccess).toBe(true)
      for (const item of agents) if (item.id !== AgentV2.NOVA_ID) expect(item.fullAccess, String(item.id)).not.toBe(true)
    }),
  )

  it.effect("a vanilla install ships Nova in goal mode", () =>
    Effect.gen(function* () {
      const agent = yield* AgentV2.Service
      yield* AgentPlugin.Plugin.effect(
        host({
          agent: agentHost(agent),
        }),
      ).pipe(
        Effect.provideService(
          Location.Service,
          Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
        ),
      )

      const nova = yield* agent.get(AgentV2.NOVA_ID)
      expect(AgentV2.kindOf(nova)).toBe("agent")
      expect(AgentV2.operationModeOf(nova)).toBe("unattended")
    }),
  )

  it.effect("every addressable built-in is nameable, titled, and says something the title does not", () =>
    Effect.gen(function* () {
      const agent = yield* AgentV2.Service
      yield* AgentPlugin.Plugin.effect(
        host({
          agent: agentHost(agent),
        }),
      ).pipe(
        Effect.provideService(
          Location.Service,
          Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
        ),
      )

      const roster = ColleagueTool.addressable(yield* agent.all(), AgentV2.ID.make("plan"))
      expect(roster.map((item) => String(item.id)).sort()).toEqual([AgentV2.NOVA_ID, AgentV2.OWNER_ID])
      for (const colleague of roster) {
        const id = String(colleague.id)
        expect(colleague.name?.trim(), `${id} has no display name`).toBeTruthy()
        expect(colleague.title?.trim(), `${id} has no job title`).toBeTruthy()
        expect(colleague.name?.trim(), `${id} is displayed under its own id`).not.toBe(id)
        const restated = `${colleague.name}, ${colleague.title}.`
        expect(colleague.description?.trim(), `${id} restates its name and title`).not.toBe(restated)
      }
    }),
  )

  it.effect("🔴 the anonymous agents are RETIRED: not agents, not colleagues, not the default", () =>
    Effect.gen(function* () {
      const agent = yield* AgentV2.Service
      yield* AgentPlugin.Plugin.effect(
        host({
          agent: agentHost(agent),
        }),
      ).pipe(
        Effect.provideService(
          Location.Service,
          Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
        ),
      )

      const all = yield* agent.all()
      const ids = all.map((item) => String(item.id))
      for (const retired of [AgentV2.BUILD_ID, "plan"]) {
        expect(ids, `${retired} is still an agent`).not.toContain(retired)
        expect(AgentV2.POSTURE_IDS.has(retired), `${retired} left the retired-id vocabulary`).toBe(true)
        expect(AgentV2.isColleague({ id: retired, mode: "primary" }), `${retired} reads as a colleague`).toBe(false)
      }
      expect(ColleagueTool.addressable(all, AgentV2.ID.make("plan")).map((item) => String(item.id))).toEqual([
        AgentV2.OWNER_ID,
        AgentV2.NOVA_ID,
      ])
      expect(AgentV2.DEFAULT_COLLEAGUE_ID).not.toBe(AgentV2.BUILD_ID)
    }),
  )
})

describe("AgentV2.effectivePaused — the invariant is derived, not copied", () => {
  const node = (
    id: string,
    over: { superior?: string; paused?: boolean; service?: boolean; hidden?: boolean; mode?: string } = {},
  ) => ({ id, mode: "primary", hidden: false, ...over })

  test("a subordinate is paused whenever any ancestor is, at any depth", () => {
    const paused = AgentV2.effectivePaused([
      node("nova", { paused: true }),
      node("boss", { superior: "nova" }),
      node("sub", { superior: "boss" }),
      node("other"),
    ])
    expect([...paused].sort()).toEqual(["boss", "nova", "other", "sub"])
  })

  test("a subordinate the person resumed by name keeps running under a paused superior, and so does its line", () => {
    const paused = AgentV2.effectivePaused([
      node("nova", { paused: true }),
      node("boss", { superior: "nova" }),
      node("raised", { superior: "boss", paused: false }),
      node("under-raised", { superior: "raised" }),
    ])
    expect([...paused].sort()).toEqual(["boss", "nova"])
  })

  test("the stored layers give the live instance's answer: Nova paused, three workers resumed by name", () => {
    const paused = AgentV2.effectivePausedFromStored({
      nova: [{ disabled: true }],
      lamprias: [{ kind: "agent" }],
      sopitis: [{ superior: "lamprias", disabled: false }],
      geryon: [{ superior: "lamprias", disabled: false }],
      daedalus: [{ superior: "lamprias", disabled: false }],
    })
    expect([...paused].sort()).toEqual(["lamprias", "nova"])
  })

  test("clearing the ancestor releases exactly those whose own flag is unset", () => {
    const paused = AgentV2.effectivePaused([
      node("nova"),
      node("boss", { superior: "nova" }),
      node("sub", { superior: "boss", paused: true }),
    ])
    expect([...paused]).toEqual(["sub"])
  })

  test("machinery is never dragged down by a paused officer, and a corrupt cycle terminates", () => {
    const paused = AgentV2.effectivePaused([
      node("nova", { paused: true }),
      node("compaction", { service: true }),
      node("a", { superior: "b" }),
      node("b", { superior: "a" }),
    ])
    expect(paused.has("compaction")).toBe(false)
    expect(paused.has("a")).toBe(true)
    expect(paused.has("b")).toBe(true)
  })

  test("subtreeOf returns the officer and its descendants, never a sibling or an ancestor", () => {
    const roster = [
      node("nova"),
      node("boss", { superior: "nova" }),
      node("peer", { superior: "nova" }),
      node("sub", { superior: "boss" }),
      node("grand", { superior: "sub" }),
    ]
    expect([...AgentV2.subtreeOf("boss", roster)].sort()).toEqual(["boss", "grand", "sub"])
    expect([...AgentV2.subtreeOf("peer", roster)]).toEqual(["peer"])
  })

  test("subtreeOf terminates on a corrupt reporting cycle instead of looping", () => {
    const roster = [node("nova"), node("a", { superior: "b" }), node("b", { superior: "a" })]
    expect([...AgentV2.subtreeOf("nova", roster)].sort()).toEqual(["a", "b", "nova"])
  })
})
