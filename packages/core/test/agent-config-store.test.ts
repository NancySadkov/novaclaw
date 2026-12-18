import { describe, expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { sql } from "drizzle-orm"
import { Effect, Logger, Schema } from "effect"
import { AgentConfigSeed } from "@novaclaw/core/agent-config-seed"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { AvatarAssignment } from "@novaclaw/core/agent/avatar-assignment"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Nudge } from "@novaclaw/core/nudge"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, AgentConfigStore.node, FSUtil.node])))
const decodeAgent = Schema.decodeUnknownSync(ConfigAgent.Info)

const withWarnings = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const warnings: string[] = []
    const collector = Logger.make((options: Logger.Options<unknown>) => {
      if (options.logLevel !== "Warn") return
      const parts = Array.isArray(options.message) ? options.message : [options.message]
      warnings.push(parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" "))
    })
    return effect.pipe(
      Effect.provide(Logger.layer([collector])),
      Effect.map((value) => ({ value, warnings })),
    )
  })

describe("AgentConfigStore", () => {
  it.effect("names the operator by what they entered, else their account's full name, else the login name", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      const login = AgentConfigStore.operatorName({}, undefined)
      expect(yield* AgentConfigStore.resolvedOperatorName(store)).toBe(login)
      yield* store.setAccountName("  Ada Lovelace ")
      expect(yield* store.accountName()).toBe("Ada Lovelace")
      expect(yield* AgentConfigStore.resolvedOperatorName(store)).toBe("Ada Lovelace")
      yield* store.setLayers("owner", [decodeAgent({ name: "Nancy" })])
      expect(yield* AgentConfigStore.resolvedOperatorName(store)).toBe("Nancy")
      yield* store.setLayers("owner", [])
      yield* store.setAccountName(undefined)
      expect(yield* store.accountName()).toBeUndefined()
      expect(yield* AgentConfigStore.resolvedOperatorName(store)).toBe(login)
    }),
  )

  it.effect("there is one operator: the person by default, any colleague once made operator, the person again if that colleague is gone", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      expect(yield* store.operatorAgent()).toBe("owner")
      yield* store.setLayers("agt_elara", [decodeAgent({ name: "Elara" })])
      yield* store.setOperatorAgent("agt_elara")
      expect(yield* store.operatorAgent()).toBe("agt_elara")
      yield* store.setOperatorAgent("owner")
      expect(yield* store.operatorAgent()).toBe("owner")
      yield* store.setOperatorAgent("agt_elara")
      yield* store.removeAgent("agt_elara")
      expect(yield* store.operatorAgent()).toBe("owner")
    }),
  )

  it.effect("🔴 a Chat officer promoted to Agent gets the shipped Nudges, even if it still carries the retired chat flag", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      yield* store.setLayers("elara", [decodeAgent({ name: "Elara", shortChat: true, kind: "agent" })])
      yield* store.setLayers("legacy", [decodeAgent({ shortChat: true })])
      const configured = yield* store.configured()
      expect(AgentConfigStore.fold(configured.elara ?? [])?.nudges?.map((item) => item.id)).toEqual(
        Nudge.defaults().map((item) => item.id),
      )
      expect(
        AgentConfigStore.fold(configured.legacy ?? [])?.nudges?.map((item) => item.id),
        "the retired chat flag alone no longer makes a Chat",
      ).toEqual(Nudge.defaults().map((item) => item.id))

      yield* store.setLayers("elara", [decodeAgent({ name: "Elara", shortChat: true, kind: "chat" })])
      expect(AgentConfigStore.fold((yield* store.configured()).elara ?? [])?.nudges, "demoted back to Chat").toBeUndefined()
    }),
  )

  it.effect("resolves shipped Nudges in each officer's settings and honors an explicit empty list", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      yield* store.setLayers("postal", [decodeAgent({ title: "Postal agent" })])
      yield* store.setLayers("chat", [decodeAgent({ kind: "chat" })])
      const configured = yield* store.configured()
      expect(AgentConfigStore.fold(configured.postal ?? [])?.nudges?.map((item) => item.id)).toEqual(
        Nudge.defaults().map((item) => item.id),
      )
      expect(AgentConfigStore.fold(configured.nova ?? [])?.nudges?.map((item) => item.id)).toEqual(
        Nudge.defaults().map((item) => item.id),
      )
      expect(AgentConfigStore.fold(configured.chat ?? [])?.nudges).toBeUndefined()
      expect(AgentConfigStore.fold((yield* store.agents()).postal ?? [])?.nudges).toBeUndefined()

      yield* store.setLayers("postal", [decodeAgent({ title: "Postal agent", nudges: [] })])
      expect(AgentConfigStore.fold((yield* store.configured()).postal ?? [])?.nudges).toEqual([])
    }),
  )

  it.effect("uses current shipped definitions for stored builtins and keeps officer choices", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      const old = Nudge.defaults().find((item) => item.id === Nudge.BLOATED_TODO_ID)!
      yield* store.setLayers("postal", [
        decodeAgent({
          nudges: [
            { ...old, text: "The $(absolute_file_path) got bloated - reduce to 30kb, remove completed items and cruft, use simple direct concise language.", enabled: false },
            { id: "personal", name: "Personal", hook: { type: "after-compaction" }, text: "Keep me." },
          ],
        }),
      ])
      const resolved = AgentConfigStore.fold((yield* store.configured()).postal ?? [])?.nudges ?? []
      expect(resolved[0]).toEqual({ ...old, enabled: false })
      expect(resolved[1]?.text).toBe("Keep me.")
      expect(AgentConfigStore.fold((yield* store.agents()).postal ?? [])?.nudges?.[0]?.text).toContain("30kb")

      yield* store.setLayers("tailored", [decodeAgent({ nudges: [{ ...old, text: "My own wording." }] })])
      expect(AgentConfigStore.fold((yield* store.configured()).tailored ?? [])?.nudges?.[0]?.text).toBe("My own wording.")
    }),
  )

  it.effect("round-trips ordered layers, replaces on set, removes, and reports emptiness", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      expect(yield* store.isEmpty()).toBe(true)

      const layers = [decodeAgent({ description: "first" }), decodeAgent({ hidden: true })]
      yield* store.setLayers("reviewer", layers)
      expect(yield* store.isEmpty()).toBe(false)
      expect((yield* store.agents()).reviewer).toEqual(layers)

      yield* store.setLayers("reviewer", [decodeAgent({ description: "second" })])
      expect((yield* store.agents()).reviewer).toEqual([decodeAgent({ description: "second" })])

      yield* store.removeAgent("reviewer")
      expect(yield* store.isEmpty()).toBe(true)
    }),
  )

  it.effect("retirement releases an avatar while a plain config reset preserves it", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      const layer = [decodeAgent({ description: "portrait owner" })]

      yield* store.setLayers("retiring-officer", layer)
      const retiredSlot = yield* Effect.promise(() => AvatarAssignment.claim("retiring-officer"))
      expect(retiredSlot).toBeDefined()
      yield* AgentConfigStore.retire(store, "retiring-officer")
      expect(yield* Effect.promise(() => AvatarAssignment.claim("retiring-officer"))).toBeUndefined()

      yield* store.setLayers("governing-agent", layer)
      const governingSlot = yield* Effect.promise(() => AvatarAssignment.claim("governing-agent"))
      yield* store.removeAgent("governing-agent")
      expect(yield* Effect.promise(() => AvatarAssignment.claim("governing-agent"))).toBe(governingSlot)
    }),
  )

  it.effect("one malformed layers row is skipped BY NAME; every other agent still loads", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      const { db } = yield* Database.Service
      yield* store.setLayers("healthy", [decodeAgent({ description: "still here" })])
      yield* store.setLayers("also-healthy", [decodeAgent({ hidden: true })])

      yield* db
        .run(
          sql`INSERT INTO agent_config (name, layers, time_created, time_updated)
              VALUES ('not-a-list', '"nope"', 0, 0), ('bad-field', '[{"hidden":"yes"}]', 0, 0)`,
        )
        .pipe(Effect.orDie)

      const { value: agents, warnings } = yield* withWarnings(store.agents())
      expect(agents.healthy).toEqual([decodeAgent({ description: "still here" })])
      expect(agents["also-healthy"]).toEqual([decodeAgent({ hidden: true })])
      expect(agents["not-a-list"]).toBeUndefined()
      expect(agents["bad-field"]).toBeUndefined()
      expect(Object.keys(agents).sort()).toEqual(["also-healthy", "healthy"])

      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain("not-a-list")
      expect(warnings[0]).toContain("bad-field")
      expect(warnings[0]).toContain("agent_config")
      expect(warnings[0]).not.toContain("healthy:")

      expect((yield* withWarnings(store.agents())).warnings).toEqual([])

      expect(yield* store.isEmpty()).toBe(false)
      const remaining = (yield* db.get(sql`SELECT count(*) AS count FROM agent_config`).pipe(Effect.orDie)) as {
        count: number
      }
      expect(remaining.count).toBe(4)
    }),
  )

  it.effect("default agent: set wins, setDefaultIfEmpty never clobbers", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      expect(yield* store.getDefault()).toBeUndefined()
      yield* store.setDefaultIfEmpty("build")
      expect(yield* store.getDefault()).toBe("build")
      yield* store.setDefaultIfEmpty("plan")
      expect(yield* store.getDefault()).toBe("build")
      yield* store.setDefault("plan")
      expect(yield* store.getDefault()).toBe("plan")
    }),
  )

  it.effect("jsonc seed imports agents + default once and is idempotent (store edits win)", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const globalDir = path.join(dir.path, "global")
      yield* Effect.promise(async () => {
        await fs.mkdir(globalDir, { recursive: true })
        await fs.writeFile(
          path.join(globalDir, "config.json"),
          JSON.stringify({ agents: { reviewer: { description: "global reviewer" } } }),
        )
        await fs.writeFile(
          path.join(globalDir, "novaclaw.jsonc"),
          JSON.stringify({
            default_agent: "reviewer",
            agents: { reviewer: { hidden: true }, scribe: { description: "project scribe" } },
          }),
        )
      })

      yield* AgentConfigSeed.seedFromDirectory(globalDir)
      const first = yield* store.agents()
      const reviewer = idNamed(first, "Reviewer")
      const scribe = idNamed(first, "Scribe")
      expect(reviewer).toMatch(/^agt_[0-9a-f]{16}$/)
      expect(first[reviewer]).toEqual([
        decodeAgent({ description: "global reviewer" }),
        decodeAgent({ hidden: true }),
        decodeAgent({ name: "Reviewer" }),
      ])
      expect(first[scribe]).toEqual([decodeAgent({ description: "project scribe" }), decodeAgent({ name: "Scribe" })])
      expect(yield* store.getDefault()).toBe(reviewer)

      yield* store.setLayers(reviewer, [decodeAgent({ description: "user edited" })])
      yield* store.setDefault(scribe)
      yield* AgentConfigSeed.seedFromDirectory(globalDir)
      expect((yield* store.agents())[reviewer]).toEqual([decodeAgent({ description: "user edited" })])
      expect(yield* store.getDefault()).toBe(scribe)
    }),
  )
})

function idNamed(agents: Record<string, readonly { readonly name?: string }[]>, name: string): string {
  const found = Object.entries(agents).find(([, layers]) => layers.some((layer) => layer.name === name))
  if (found === undefined) throw new Error(`no seeded agent is named ${name}`)
  return found[0]
}

describe("the roster a CLEAN install opens with", () => {
  it.effect("seeds the shipped colleagues with NO config file present", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const globalDir = path.join(dir.path, "global")
      yield* Effect.promise(() => fs.mkdir(globalDir, { recursive: true }))

      yield* AgentConfigSeed.seedFromDirectory(globalDir)
      const seeded = yield* store.agents()
      const agents = Object.fromEntries(
        ["Xenia", "Daedalus", "Myron", "Researcher"].map((name) => [name.toLowerCase(), seeded[idNamed(seeded, name)]]),
      )
      for (const id of ["xenia", "daedalus", "myron", "researcher"])
        expect(agents[id]?.[0]?.superior, id).toBe("owner")
      expect(agents.xenia).toHaveLength(1)
      expect(agents.xenia?.[0]?.kind).toBe("chat")
      expect((agents.xenia?.[0] as Record<string, unknown> | undefined)?.["shortChat"], "the seed writes the retired chat flag again").toBeUndefined()
      expect(agents.xenia?.[0]?.system).toBeUndefined()
      expect(agents.myron?.[0]?.system).toContain("Use ImageMagick for basic graphics work.")
      expect(agents.daedalus?.[0]?.system).not.toContain("Use ImageMagick for basic graphics work.")
      expect(agents.owner).toBeUndefined()
    }),
  )

  it.effect("a retired shipped colleague STAYS retired across a re-seed", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const globalDir = path.join(dir.path, "global")
      yield* Effect.promise(() => fs.mkdir(globalDir, { recursive: true }))

      yield* AgentConfigSeed.seedFromDirectory(globalDir)
      yield* store.removeAgent("xenia")
      yield* AgentConfigSeed.seedFromDirectory(globalDir)
      expect(Object.keys(yield* store.agents())).not.toContain("xenia")
    }),
  )
})

describe("AgentConfigStore.repinModel", () => {
  test("switches an officer pinned to a deleted model onto the replacement", () => {
    const next = AgentConfigStore.repinModel([decodeAgent({ name: "A", model: "p/x", system: "hi" })], "p/x", "p/y")
    expect(next).toBeDefined()
    const folded = AgentConfigStore.fold(next!)
    expect(folded?.model).toBe("p/y")
    expect(folded?.system).toBe("hi")
  })

  test("with no replacement the pin is removed from EVERY layer", () => {
    const next = AgentConfigStore.repinModel(
      [decodeAgent({ model: "p/x" }), decodeAgent({ name: "A", model: "p/x" })],
      "p/x",
      undefined,
    )
    expect(AgentConfigStore.fold(next!)?.model).toBeUndefined()
    expect(AgentConfigStore.fold(next!)?.name).toBe("A")
  })


  test("an officer that does not name the model is untouched", () => {
    expect(AgentConfigStore.repinModel([decodeAgent({ model: "a/b" })], "p/x", "p/y")).toBeUndefined()
  })
})

describe("AgentConfigStore.repinModelWhere", () => {
  test("a whole provider's models are re-pinned by one predicate", () => {
    const next = AgentConfigStore.repinModelWhere(
      [decodeAgent({ model: "zen/a" }), decodeAgent({ model: "zen/c" })],
      (named) => named.startsWith("zen/"),
      "local/keep",
    )
    expect(AgentConfigStore.fold(next!)?.model).toBe("local/keep")
  })

  test("a predicate that matches nothing leaves the officer alone", () => {
    expect(
      AgentConfigStore.repinModelWhere([decodeAgent({ model: "a/b" })], (named) => named.startsWith("zen/"), "x/y"),
    ).toBeUndefined()
  })
})

describe("the separate reasoning model is retired", () => {
  test("the config schema no longer CARRIES a reasoningModel, so the split cannot be set again", () => {
    const decoded = Schema.decodeUnknownSync(ConfigAgent.Info)({ model: "a/b", reasoningModel: "a/c" })
    expect("reasoningModel" in decoded).toBe(false)
    expect(decoded.model).toBe("a/b")
  })
})
