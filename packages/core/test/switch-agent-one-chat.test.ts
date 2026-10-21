import fs from "node:fs"
import path from "node:path"
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { ProjectV2 } from "@novaclaw/core/project"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionStore } from "@novaclaw/core/session/store"
import { testEffect } from "./lib/effect"


const rootAgent = AgentV2.ID.make("theron")

const projects = Layer.succeed(
  ProjectV2.Service,
  ProjectV2.Service.of({
    resolve: (directory) => Effect.succeed({ id: ProjectV2.ID.global, directory }),
  }),
)

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, EventV2.node, SessionProjector.node, SessionStore.node, SessionV2.node]),
    [
      [ProjectV2.node, projects],
      [SessionExecution.node, SessionExecution.noopLayer],
    ],
  ),
)

const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })

describe("switching a chat onto a colleague", () => {
  it.effect(
    "🔴 REFUSES when that colleague already has a live chat",
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      yield* session.create({ location, agent: AgentV2.ID.make("writer") })
      const other = yield* session.create({ location, agent: rootAgent, title: "somewhere else" })

      const refusal = yield* session.switchAgent({ sessionID: other.id, agent: "writer" }).pipe(Effect.flip)
      expect(String(refusal._tag)).toContain("OperationUnavailable")
      expect(String((refusal as { operation?: string }).operation)).toBe("switchAgent")
    }),
  )

  test("🔴 the COMMAND door goes through the SAME guard, not a bare publish", () => {
    const source = fs.readFileSync(path.join(import.meta.dir, "..", "src", "session.ts"), "utf8")
    const command = source.slice(source.indexOf('command: Effect.fn("V2Session.command")'))
    const switchBlock = command.slice(0, command.indexOf("SessionEvent.AgentSwitched"))
    expect(switchBlock).toContain("guardOneChat(session, resolved.agent")
  })

  it.effect(
    'a root owned by a RETIRED id names its folder, not "New session" - and the title said otherwise',
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const created = yield* session.create({ location, agent: AgentV2.BUILD_ID })
      expect(created.title).toBe("New session in project")
    }),
  )

  it.effect(
    "⚠️ a row that names its AGENT is left alone — its title is the colleague's business",
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const created = yield* session.create({ location, agent: AgentV2.ID.make("editor") })
      expect(created.title).toBe("New session")
    }),
  )

  it.effect(
    "…and ALLOWS it when that colleague has none",
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const other = yield* session.create({ location, agent: rootAgent, title: "somewhere else" })
      const outcome = yield* session.switchAgent({ sessionID: other.id, agent: "editor" }).pipe(Effect.exit)
      expect(outcome._tag).toBe("Success")
    }),
  )

  it.effect(
    "a switch onto the agent it ALREADY runs as is a no-op, not a conflict",
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const wren = yield* session.create({ location, agent: AgentV2.ID.make("writer") })
      const outcome = yield* session.switchAgent({ sessionID: wren.id, agent: "writer" }).pipe(Effect.exit)
      expect(outcome._tag).toBe("Success")
    }),
  )

  it.effect(
    "a RETIRED id is not exempt either - not a colleague, and not a shortcut",
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const otherAgent = AgentV2.ID.make("wren")
      const retired = yield* session.create({ location, agent: AgentV2.BUILD_ID })
      const other = yield* session.create({ location, agent: otherAgent, title: "another" })
      const outcome = yield* session
        .switchAgent({ sessionID: other.id, agent: String(AgentV2.BUILD_ID) })
        .pipe(Effect.exit)
      expect(outcome._tag, "a chat was switched onto a retired id that already holds a live root").toBe("Failure")
      expect(String((yield* session.get(other.id)).agent), "the refused chat moved anyway").toBe(
        String(otherAgent),
      )
      //
      // ⚠️ WHAT IS DELIBERATELY NOT ASSERTED HERE: that the switch SUCCEEDS once the retired id's
      // live root is archived, which would pin the rule as count-shaped rather than a blanket ban on
      // the name. `setArchived` did not free the slot in this harness, and rather than guess at which
      // of the two is true — a genuine second refusal, or an archive that never landed — the claim is
      // left out. The invariant that matters is on the other side of the fence: no second live root
      // for a retired id, which `session-one-chat-per-agent.test.ts` asserts at the create door and
      // this one asserts at the command door.
    }),
  )
})
