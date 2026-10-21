export * as AgentReassignment from "./reassignment"

import { DateTime, Effect, Exit, Layer } from "effect"
import { Database } from "../database/database"
import { Log } from "@novaclaw/schema/log"
import { makeGlobalNode } from "../effect/app-node"
import { EventV2 } from "../event"
import { AbsolutePath } from "../schema"
import { AgentV2 } from "../agent"
import { ProjectV2 } from "../project"
import { createSessionRecord, ensureLiveChat } from "../session"
import { AgentConfigStore } from "../agent-config-store"
import { SessionPatch } from "../session/patch"
import { SessionStore } from "../session/store"
import { SessionEvent } from "../session/event"
import { SessionMessage } from "../session/message"
import { SessionSchema } from "../session/schema"
import { AgentWorkspace } from "./workspace"
import { GraphRegistry } from "./graph-registry"


export interface Move {
  readonly agentID: string
  readonly from: string
  readonly to: string
  readonly ownScratch: boolean
}

type Listener = { readonly notify: (move: Move) => Effect.Effect<void> }

const listeners = GraphRegistry.make<Listener>()

export const register = (notify: (move: Move) => Effect.Effect<void>) => listeners.register({ notify })

export const registered = (graph?: GraphRegistry.Graph): number => listeners.entries(graph).length

export const announce = (move: Move): Effect.Effect<void> =>
  Effect.flatMap(listeners.visible, (live) =>
    Effect.forEach(live, (listener) => listener.notify(move).pipe(Effect.catchCause(() => Effect.void)), {
      discard: true,
    }),
  )

export const notice = AgentWorkspace.reassignmentNotice

export const deliver = (input: {
  readonly db: Database.Interface["db"]
  readonly events: EventV2.Interface
  readonly projects: ProjectV2.Interface
  readonly store: SessionStore.Interface
  readonly agentConfigs: AgentConfigStore.Interface
  readonly move: Move
}): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const chatID = yield* ensureLiveChat(
      { db: input.db, events: input.events, projects: input.projects, store: input.store, agentConfigs: input.agentConfigs },
      AgentV2.ID.make(input.move.agentID),
    )
    if (chatID === undefined) return false

    const previous = yield* input.store.context(chatID).pipe(
      Effect.catchTag("Session.MessageDecodeError", (error) =>
        Log.event("session.message.decode.failed", {
          "session.id": error.sessionID,
          "session.message": error.messageID,
          "session.ref": `err_${crypto.randomUUID().slice(0, 8)}`,
        }).pipe(Effect.as([] as SessionMessage.Message[])),
      ),
    )
    const hadModelOutput = AgentWorkspace.hasModelOutput(previous)

    const resolved = yield* Effect.exit(input.projects.resolve(AbsolutePath.make(input.move.to)))
    if (!Exit.isSuccess(resolved)) {
      yield* Log.event("agent.reassign.successor.failed", {
        "agent.id": input.move.agentID,
        "session.id": chatID,
        "agent.fault": Log.fault(resolved.cause),
      })
      return false
    }

    const at = DateTime.makeUnsafe(Date.now())
    yield* SessionPatch.patchSessionRecord(
      { db: input.db, events: input.events },
      chatID,
      (info) => ({ ...info, time: { ...info.time, archived: at } }),
    )

    const created = yield* Effect.exit(
      createSessionRecord(
        { db: input.db, events: input.events, projects: input.projects, store: input.store },
        {
          agent: AgentV2.ID.make(input.move.agentID),
          location: { directory: AbsolutePath.make(input.move.to) },
        },
      ),
    )
    if (!Exit.isSuccess(created)) {
      yield* Log.event("agent.reassign.successor.failed", {
        "agent.id": input.move.agentID,
        "session.id": chatID,
        "agent.fault": Log.fault(created.cause),
      })
      return false
    }
    const successor = created.value

    if (hadModelOutput) {
      yield* input.events
      .publish(SessionEvent.Synthetic, {
        sessionID: successor.id,
        messageID: SessionMessage.ID.create(),
        timestamp: yield* DateTime.now,
        text: notice(input.move),
      })
      // ⚠️ SAID, not swallowed. The header's "nobody registered is not an error" covers a MISSING
      // listener — an offline config edit with no chat to deliver into. This is the opposite case:
      // the chat exists and the notice is the only account the user gets of why their colleague's
      // old conversation ended. Losing it silently is the swallow this module was written to remove,
      // one seam up.
      .pipe(
        Effect.catchCause((cause) =>
          Log.event("agent.reassign.notice.failed", {
            "agent.id": input.move.agentID,
            "session.id": successor.id,
            "agent.fault": Log.fault(cause),
          }),
        ),
      )
    }
    return true
  })

export const node = makeGlobalNode({
  name: "agent/reassignment",
  layer: Layer.effectDiscard(
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      const projects = yield* ProjectV2.Service
      const store = yield* SessionStore.Service
      const agentConfigs = yield* AgentConfigStore.Service
      yield* register((move) => deliver({ db, events, projects, store, agentConfigs, move }).pipe(Effect.asVoid))
    }),
  ),
  deps: [Database.node, EventV2.node, ProjectV2.node, SessionStore.node, AgentConfigStore.node],
})
