import { projectFolders } from "./lib/access"
import { describe, expect } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { Access } from "@novaclaw/core/access"
import { AgentV2 } from "@novaclaw/core/agent"
import { Config } from "@novaclaw/core/config"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { CapabilityRegistry } from "@novaclaw/core/effect/capability-registry"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { TrainTool } from "@novaclaw/core/tool/train"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import * as TrainService from "@novaclaw/core/train/service"
import { it } from "./lib/effect"
import { bypassedPolicyGate, executeTool, toolIdentity } from "./lib/tool"

const sessionID = SessionV2.ID.make("ses_train_lora_tool")
const SELF = "agt_builder"

const roster = [
  { id: String(AgentV2.NOVA_ID), name: "Nova", mode: "primary" },
  { id: SELF, name: "Builder", superior: String(AgentV2.NOVA_ID), mode: "primary" },
  { id: "agt_child", name: "Child", superior: SELF, mode: "primary" },
  { id: "agt_stranger", name: "Stranger", superior: String(AgentV2.NOVA_ID), mode: "primary" },
]

const calls: string[] = []

const trainStub = (exportFile: string) =>
  Layer.succeed(
    TrainService.Service,
    TrainService.Service.of({
      status: () => Effect.succeed({ pipelines: [], plans: [], queued: [], recent: [] } as never),
      lora: (agent: string) => Effect.succeed(agent === "agt_child" ? ({ live: "child-a" } as never) : undefined),
      exportLora: (agent: string, adapter: string) =>
        Effect.sync(() => {
          calls.push(`export ${agent} ${adapter}`)
          writeFileSync(exportFile, "zip-bytes")
          return { ok: true as const, file: exportFile, filename: `${adapter}.nova-lora.zip` }
        }),
      loadLora: (agent: string, from: TrainService.LoadFrom) =>
        Effect.sync(() => {
          calls.push(`load ${agent} ${from.kind === "file" ? from.file : from.adapter}`)
          return { ok: true as const, message: `loaded for ${agent}` }
        }),
    } as unknown as TrainService.Interface),
  )

const rosterStub = Layer.succeed(AgentV2.Service, { all: () => Effect.succeed(roster as never) } as unknown as AgentV2.Interface)

const withTool = <A, E>(exportFile: string, body: (registry: ToolRegistry.Interface) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    return yield* body(yield* ToolRegistry.Service)
  }).pipe(
    Effect.provide(
      AppNodeBuilder.build(LayerNode.group([ToolRegistry.node, ToolRegistry.toolsNode, TrainTool.node, Database.node]), [
        [TrainService.node, trainStub(exportFile)],
        [AgentV2.node, rosterStub],
        [ToolOutputStore.node, Layer.mock(ToolOutputStore.Service, { bound: (input) => Effect.succeed({ output: input.output, outputPaths: [] }) })],
        [ToolPolicyGate.node, bypassedPolicyGate],
        [Access.node, Layer.succeed(Access.Service, Access.Service.of({ check: () => Effect.void, fullAccess: () => Effect.succeed(true), folders: () => projectFolders(true) }))],
        [Config.node, Layer.succeed(Config.Service, Config.Service.of({ entries: () => Effect.succeed([]) }))],
        [
          CapabilityRegistry.node,
          Layer.succeed(
            CapabilityRegistry.Service,
            CapabilityRegistry.Service.of({
              inspect: () => Effect.succeed([]),
              lines: () => Effect.succeed([]),
              retry: (name) => Effect.fail(new CapabilityRegistry.NotFoundError({ name })),
              register: () => Effect.void,
            }),
          ),
        ],
        [SessionScheduler.node, SessionScheduler.layer],
      ]),
    ),
  )

let counter = 0
const call = (registry: ToolRegistry.Interface, input: unknown) =>
  executeTool(registry, { sessionID, ...toolIdentity, agent: AgentV2.ID.make(SELF), call: { type: "tool-call", id: `call-${++counter}`, name: "train", input } }).pipe(
    Effect.map((result) => ({ type: result.type, text: String(result.value) })),
  )

describe("the train tool saves and loads LoRAs of other colleagues, never the caller's own", () => {
  it.live("saves a subordinate's live adapter to the asked path and loads a file or a colleague's adapter onto it", () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "train-lora-tool-"))
    const exportFile = path.join(folder, "server-side.zip")
    const target = path.join(folder, "out", "child.nova-lora.zip")
    calls.length = 0
    return withTool(exportFile, (registry) =>
      Effect.gen(function* () {
        const saved = yield* call(registry, { op: "lora_save", agent: "Child", file: target })
        expect(saved.text).toContain(`saved to ${target}`)
        expect(readFileSync(target, "utf8")).toBe("zip-bytes")
        expect(existsSync(exportFile)).toBe(false)
        const fromFile = yield* call(registry, { op: "lora_load", agent: "Child", file: target })
        expect(fromFile.text).toContain("loaded for agt_child")
        const fromColleague = yield* call(registry, { op: "lora_load", agent: "Child", adapter: "stranger-a" })
        expect(fromColleague.text).toContain("loaded for agt_child")
        expect(calls).toEqual(["export agt_child child-a", `load agt_child ${target}`, "load agt_child stranger-a"])
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => rmSync(folder, { recursive: true, force: true }))))
  })

  it.live("refuses the caller's own LoRA, a colleague outside its command, a relative path, and both or neither source", () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "train-lora-tool-"))
    calls.length = 0
    return withTool(path.join(folder, "unused.zip"), (registry) =>
      Effect.gen(function* () {
        const own = yield* call(registry, { op: "lora_load", agent: "Builder", adapter: "x" })
        expect(own.text).toContain("does not save or load its own LoRA")
        const ownSave = yield* call(registry, { op: "lora_save", agent: "Builder", file: path.join(folder, "a.zip") })
        expect(ownSave.text).toContain("does not save or load its own LoRA")
        const outside = yield* call(registry, { op: "lora_load", agent: "Stranger", adapter: "x" })
        expect(outside.text).toContain("only yourself and officers below you")
        const relative = yield* call(registry, { op: "lora_save", agent: "Child", file: "child.zip" })
        expect(relative.text).toContain("absolute path")
        const both = yield* call(registry, { op: "lora_load", agent: "Child", file: path.join(folder, "a.zip"), adapter: "x" })
        expect(both.text).toContain("exactly one of file")
        const neither = yield* call(registry, { op: "lora_load", agent: "Child" })
        expect(neither.text).toContain("exactly one of file")
        expect(calls).toEqual([])
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => rmSync(folder, { recursive: true, force: true }))))
  })
})

describe("the train tool tells a colleague whether a genome it edited still links", () => {
  it.live("counts a sound genome per gene and names the first mistake of a broken one", () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "train-genome-check-"))
    const gene = (segments: unknown) =>
      JSON.stringify({ format: "novaclaw.gene/2", title: "Research", kind: "skill", on: true, weight: 1, germline: false, splice: "host", segments })
    writeFileSync(
      path.join(folder, "_genome.json"),
      JSON.stringify({
        format: "novaclaw.genome/2",
        name: "Probe",
        lineage: { generation: 0, parents: [] },
        link: { seed: 1, splice: 0 },
        train: { epochs: 2, no_think: 0, erase_identity: false, test_after: false, unlearn: [] },
        variables: [
          { name: "YOU", value: "Probe" },
          { name: "MATE", value: "Mate" },
        ],
      }),
    )
    writeFileSync(path.join(folder, "research.json"), gene([["mate:what is two plus two", "reason:Small sum.", "you:Four."]]))
    return withTool(path.join(folder, "unused.zip"), (registry) =>
      Effect.gen(function* () {
        const sound = yield* call(registry, { op: "genome_check", folder })
        expect(sound.text).toContain("links: 1 conversations.")
        expect(sound.text).toContain("- research: 1 written, 1 train")
        writeFileSync(path.join(folder, "research.json"), gene([["mate:what is two plus two", "reason:Small sum."]]))
        const broken = yield* call(registry, { op: "genome_check", folder })
        expect(broken.text).toContain("This genome does not link")
        expect(broken.text).toContain("research")
        const relative = yield* call(registry, { op: "genome_check", folder: "genome" })
        expect(relative.text).toContain("absolute path")
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => rmSync(folder, { recursive: true, force: true }))))
  })
})
