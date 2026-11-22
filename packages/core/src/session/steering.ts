import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { Log } from "@novaclaw/schema/log"
import { AgentV2 } from "../agent"
import { AgentConfigStore } from "../agent-config-store"
import { AgentConfigTable } from "../agent-config/sql"
import type { Database } from "../database/database"
import type { EventV2 } from "../event"
import { agentOf, sessionConfigChain } from "./config-resolve"
import { SessionInput } from "./input"
import { SessionMessage } from "./message"
import { resolveSessionMode } from "./mode"
import { SessionRead } from "./read"
import { Prompt } from "./prompt"
import { SessionSchema } from "./schema"
import { SessionInputTable } from "./sql"
import { applySteerProvenance } from "./steer-provenance"

export type Interjection =
  | "announced-tool-recovery"
  | "colleague"
  | "doom-loop"
  | "empty-turn"
  | "failure-streak"
  | "finish-audit"
  | "goal-drive"
  | "interjection"
  | "jail"
  | "nudge"
  | "provider-recovery"
  | "queued-work"
  | "quality"
  | "reaction"
  | "restart"
  | "stalled-peer"
  | "textual-call"
  | "truncation"
  | "unfinished-shell"
  | "unjoined-children"

export interface Injection {
  readonly sessionID: SessionSchema.ID
  readonly reason: Interjection
  readonly text: string
  readonly id?: SessionMessage.ID
  readonly once?: boolean
}

type DatabaseService = Database.Interface["db"]

export interface ResumeAuthority {
  readonly allowed: boolean
  readonly reason?: "chat" | "human" | "interactive" | "idle"
}

export function mayResume(input: {
  readonly mode: "agent" | "chat" | "human"
  readonly operationMode: "interactive" | "unattended" | undefined
  readonly hasWork?: boolean
}): ResumeAuthority {
  if (input.hasWork === false) return { allowed: false, reason: "idle" }
  if (input.mode !== "agent") return { allowed: false, reason: input.mode }
  if (input.operationMode === "interactive" && input.hasWork !== true)
    return { allowed: false, reason: "interactive" }
  return { allowed: true }
}

export const resume = Effect.fn("Session.steering.resume")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  input?: { readonly reason?: string; readonly hasWork?: boolean },
) {
  const mode = yield* resolveSessionMode(db, sessionID)
  const operationMode = mode === "agent" ? yield* resolveOperationMode(db, sessionID) : undefined
  const authority = mayResume({
    mode,
    operationMode,
    ...(input?.hasWork === undefined ? {} : { hasWork: input.hasWork }),
  })
  if (!authority.allowed) {
    yield* Log.event("session.steering.refused", {
      "session.id": sessionID,
      "steering.mode": mode,
      "steering.reason": input?.reason ?? "resume",
    })
  }
  return authority
})

const resolveOperationMode = Effect.fn("Session.steering.operationMode")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
) {
  const chain = yield* sessionConfigChain(sessionID, (id) => SessionRead.get(db, SessionSchema.ID.make(id)))
  const agentID = agentOf(chain) ?? AgentV2.DEFAULT_COLLEAGUE_ID
  if (agentID === AgentV2.OWNER_ID) return undefined
  const row = yield* db
    .select()
    .from(AgentConfigTable)
    .where(eq(AgentConfigTable.name, agentID))
    .get()
    .pipe(Effect.orDie)
  return AgentV2.operationModeOf(AgentConfigStore.fold(row?.layers ?? []))
})

export const inject = Effect.fn("Session.steering.inject")(function* (
  db: DatabaseService,
  events: EventV2.Interface,
  injection: Injection,
) {
  const mode = yield* resolveSessionMode(db, injection.sessionID)
  if (mode !== "agent") {
    yield* Log.event("session.steering.refused", {
      "session.id": injection.sessionID,
      "steering.mode": mode,
      "steering.reason": injection.reason,
    })
    return undefined
  }

  const text = applySteerProvenance(injection.text)
  if (injection.once) {
    const pending = yield* db
      .select({ prompt: SessionInputTable.prompt })
      .from(SessionInputTable)
      .where(eq(SessionInputTable.session_id, injection.sessionID))
      .all()
      .pipe(Effect.orDie)
    if (pending.some((item) => item.prompt.text === text)) return undefined
  }
  const admitted = yield* SessionInput.admit(db, events, {
    id: injection.id ?? SessionMessage.ID.create(),
    sessionID: injection.sessionID,
    prompt: Prompt.make({ text }),
    delivery: "steer",
  })

  yield* Log.event("session.steering.injected", {
    "session.id": injection.sessionID,
    "steering.reason": injection.reason,
  })
  return admitted
})

export const Steering = { inject, resume, mayResume }
