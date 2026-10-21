import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { Coordination } from "@novaclaw/core/coordination"
import { CoordinationTool } from "@novaclaw/core/tool/coordination"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { ColleagueHandoff } from "@novaclaw/core/session/colleague-handoff"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionV2 } from "@novaclaw/core/session"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { testEffect } from "./lib/effect"
import { bypassedPolicyGate, executeTool } from "./lib/tool"


const officer = (id: string, superior?: string): AgentV2.Info =>
  ({
    id: AgentV2.ID.make(id),
    request: { headers: {}, body: {} },
    mode: "all",
    hidden: false,
    permissions: [],
    ...(superior === undefined ? {} : { superior: AgentV2.ID.make(superior) }),
  }) as AgentV2.Info

const roster = [officer("nova"), officer("xenia", "nova"), officer("geryon", "xenia")]

const published: Array<{ readonly type: string; readonly data: unknown }> = []

const itTool = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([ToolRegistry.node, ToolRegistry.toolsNode, CoordinationTool.node, Database.node]),
    [
      [ToolOutputStore.node, Layer.mock(ToolOutputStore.Service, {
        bound: (input) => Effect.succeed({ output: input.output, outputPaths: [] }),
      })],
      [ToolPolicyGate.node, bypassedPolicyGate],
      [AgentV2.node, Layer.succeed(AgentV2.Service, { all: () => Effect.succeed(roster) } as never)],
      [
        ColleagueHandoff.node,
        Layer.succeed(
          ColleagueHandoff.Service,
          {
            deliver: () => Effect.succeed({ delivered: true }),
            deliverGroup: () => Effect.succeed({ delivered: ["nova"], missing: [] }),
          } as never,
        ),
      ],
      [
        EventV2.node,
        Layer.succeed(
          EventV2.Service,
          {
            publish: (definition: { readonly type: string }, data: unknown) =>
              Effect.sync(() => {
                published.push({ type: definition.type, data })
                return undefined
              }),
          } as never,
        ),
      ],
    ],
  ),
)

const sessionID = SessionV2.ID.make("ses_coordination_tool") as never as SessionSchema.ID

let callCounter = 0
const call = (registry: ToolRegistry.Interface, agent: string, input: unknown) =>
  executeTool(registry, {
    sessionID,
    agent: AgentV2.ID.make(agent),
    assistantMessageID: SessionMessage.ID.make("msg_coordination_tool"),
    call: { type: "tool-call", id: `call-${++callCounter}`, name: CoordinationTool.name, input },
  })

describe("coordination tool: titled tasks", () => {
  itTool.effect("`set` stores the title with the task and publishes the card update", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const { db } = yield* Database.Service
      published.length = 0
      const result = yield* call(registry, "xenia", {
        op: "set",
        title: "Review handshake",
        task: "reviewing the P2P handshake",
      })
      expect(result.type).not.toBe("error")
      expect(String(result.value)).toContain("Review handshake")
      expect(yield* Coordination.get(db, "xenia")).toEqual({
        title: "Review handshake",
        task: "reviewing the P2P handshake",
      })
      expect(published).toEqual([
        {
          type: "agent.coordination.updated",
          data: { agent: "xenia", title: "Review handshake", task: "reviewing the P2P handshake" },
        },
      ])
    }),
  )

  itTool.effect("`set` refuses a task with no title, and a title that is not one to three words", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const { db } = yield* Database.Service
      published.length = 0
      const missing = yield* call(registry, "xenia", { op: "set", task: "reviewing the P2P handshake" })
      expect(missing.type).toBe("error")
      const fourWords = yield* call(registry, "xenia", {
        op: "set",
        title: "Review the P2P handshake",
        task: "reviewing the P2P handshake",
      })
      expect(fourWords.type).toBe("error")
      expect(String(fourWords.value)).toContain("one to three words")
      expect(yield* Coordination.get(db, "xenia")).toBeUndefined()
      expect(published).toEqual([])
    }),
  )

  itTool.effect("`assign` titles a direct report's task, and refuses a stranger's", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const { db } = yield* Database.Service
      published.length = 0
      const result = yield* call(registry, "xenia", {
        op: "assign",
        officer: "geryon",
        title: "Draft parser",
        task: "drafting the parser",
      })
      expect(result.type).not.toBe("error")
      expect(String(result.value)).toContain("Draft parser")
      expect(yield* Coordination.get(db, "geryon")).toEqual({ title: "Draft parser", task: "drafting the parser" })
      const untitled = yield* call(registry, "xenia", { op: "assign", officer: "geryon", task: "other work" })
      expect(untitled.type).toBe("error")
      const stranger = yield* call(registry, "geryon", {
        op: "assign",
        officer: "xenia",
        title: "Take over",
        task: "taking over",
      })
      expect(stranger.type).toBe("error")
      expect(String(stranger.value)).toContain("does not report to you")
    }),
  )

  itTool.effect("`clear` removes the row and publishes the removal", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const { db } = yield* Database.Service
      yield* Coordination.put(db, "xenia", Coordination.detailOf("Review handshake", "reviewing the P2P handshake"))
      published.length = 0
      const result = yield* call(registry, "xenia", { op: "clear" })
      expect(result.type).not.toBe("error")
      expect(yield* Coordination.get(db, "xenia")).toBeUndefined()
      expect(published).toEqual([{ type: "agent.coordination.removed", data: { agent: "xenia" } }])
    }),
  )

  itTool.effect("`list` shows the titled board for the caller's team", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const { db } = yield* Database.Service
      yield* Coordination.put(db, "xenia", Coordination.detailOf("Organize migration", "organizing the migration"))
      const result = yield* call(registry, "geryon", { op: "list" })
      expect(result.type).not.toBe("error")
      expect(String(result.value)).toContain("Organize migration — organizing the migration")
      expect(String(result.value)).toContain("none set yet")
    }),
  )
})
