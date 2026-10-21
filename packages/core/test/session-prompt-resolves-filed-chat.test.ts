import { describe, expect } from "bun:test"
import { Effect, Layer, Schema } from "effect"
import { AbsolutePath } from "@novaclaw/core/schema"
import { AgentV2 } from "@novaclaw/core/agent"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Location } from "@novaclaw/core/location"
import { ProjectV2 } from "@novaclaw/core/project"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionStore } from "@novaclaw/core/session/store"
import { testEffect } from "./lib/effect"

const projects = Layer.succeed(
  ProjectV2.Service,
  ProjectV2.Service.of({
    resolve: (directory) => Effect.succeed({ id: ProjectV2.ID.global, directory }),
  }),
)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionProjector.node,
      SessionStore.node,
      AgentConfigStore.node,
      SessionV2.node,
    ]),
    [
      [ProjectV2.node, projects],
      [SessionExecution.node, SessionExecution.noopLayer],
    ],
  ),
)
const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })
const decodeAgent = Schema.decodeUnknownSync(ConfigAgent.Info)

const hire = (agent: string) =>
  Effect.gen(function* () {
    const store = yield* AgentConfigStore.Service
    yield* store.setLayers(agent, [decodeAgent({ name: AgentV2.ID.make(agent) })])
  })

describe("a prompt aimed at a filed chat", () => {
  it.effect("🔴 is ADMITTED into the colleague's current chat, not refused", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionV2.Service
      yield* hire("daedalus")
      const filed = yield* sessions.create({ location, agent: AgentV2.ID.make("daedalus"), title: "before the move" })
      yield* sessions.setArchived({ sessionID: filed.id, time: Date.now() })
      const successor = yield* sessions.create({
        location,
        agent: AgentV2.ID.make("daedalus"),
        title: "after the move",
      })
      const history = (yield* sessions.list({ directory: location.directory })).find(
        (session) => session.title === "before the move",
      )
      expect(history?.time.archived).toBeDefined()
      expect(history?.id).not.toBe(successor.id)

      const admitted = yield* sessions.prompt({ sessionID: history!.id, prompt: { text: "write hello.c here" } })

      expect(admitted.sessionID).toBe(successor.id)
      expect(admitted.prompt.text).toBe("write hello.c here")
    }),
  )

  it.effect("🔴 IS ACCEPTED EVEN WHEN THE COLLEAGUE HAS NO CHAT — the reported failure", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionV2.Service
      yield* hire("umbris")
      const filed = yield* sessions.create({ location, agent: AgentV2.ID.make("umbris"), title: "the only chat" })
      yield* sessions.setArchived({ sessionID: filed.id, time: Date.now() })
      expect(
        (yield* sessions.list({ directory: location.directory })).every((row) => row.time.archived !== undefined),
      ).toBe(true)

      const admitted = yield* sessions.prompt({ sessionID: filed.id, prompt: { text: "still here?" } })

      expect(admitted.prompt.text).toBe("still here?")
      const all = yield* sessions.list()
      const live = all.filter(
        (row) => row.time.archived === undefined && row.parentID === undefined && row.agent === "umbris",
      )
      expect(live.length).toBe(1)
      expect(live[0]!.id).toBe(admitted.sessionID)
      const filedRow = yield* sessions.get(filed.id)
      expect(filedRow.time.archived).toBeUndefined()
      const history = all.find((row) => row.time.archived !== undefined)
      expect(history).toBeDefined()
      expect(history!.title).toBe("the only chat")
    }),
  )

  it.effect("a chat NOBODY live owns routes to the governing officer, never onto a retired id", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionV2.Service
      const filed = yield* sessions.create({ location, agent: AgentV2.ID.make("myron"), title: "retired" })
      yield* sessions.setArchived({ sessionID: filed.id, time: Date.now() })

      const admitted = yield* sessions.prompt({ sessionID: filed.id, prompt: { text: "anything" } })

      expect(admitted.sessionID).not.toBe(filed.id)
      const restored = yield* sessions.get(filed.id)
      expect(restored.time.archived).toBeDefined()
      expect(restored.agent).toBe(AgentV2.ID.make("myron"))
      const governing = yield* sessions.get(admitted.sessionID)
      expect(governing.agent).toBe(AgentV2.NOVA_ID)
    }),
  )

  it.effect("CONTROL — a LIVE session takes the same prompt in place", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionV2.Service
      yield* hire("xenia")
      const live = yield* sessions.create({ location, agent: AgentV2.ID.make("xenia"), title: "working" })
      const admitted = yield* sessions.prompt({ sessionID: live.id, prompt: { text: "write hello.c here" } })
      expect(admitted.sessionID).toBe(live.id)
    }),
  )

  it.effect("CONTROL — Nova resolves through itself, and Nova is never in the config store", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionV2.Service
      expect((yield* (yield* AgentConfigStore.Service).agents())[AgentV2.NOVA_ID]).toBeUndefined()
      const filed = yield* sessions.create({ location, agent: AgentV2.NOVA_ID, title: "filed" })
      yield* sessions.setArchived({ sessionID: filed.id, time: Date.now() })
      const successor = yield* sessions.create({ location, agent: AgentV2.NOVA_ID, title: "current" })

      const admitted = yield* sessions.prompt({ sessionID: filed.id, prompt: { text: "status?" } })

      expect(admitted.sessionID).toBe(successor.id)
    }),
  )
})
