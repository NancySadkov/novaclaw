export * as SessionReceipt from "./receipt"

import { and, asc, eq, gte } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import type { SessionSchema } from "./schema"
import { decodeServingIdentities, SessionExecutionTable, SessionTable, TodoSnapshotTable } from "./sql"
import { SessionQualityCheckTable } from "./quality-check.sql"
import { SessionPolicyDecisionTable } from "../tool-policy.sql"


export interface Check {
  readonly label: string
  readonly command: string
  readonly outcome: string
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly durationMs: number | null
  readonly at: number
}

export interface PolicyDecision {
  readonly toolCallID: string
  readonly tool: string
  readonly decision: string
  readonly detail: string
  readonly providers: ReadonlyArray<{ readonly id: string; readonly outcome: string; readonly detail?: string }>
  readonly patched?: Record<string, unknown>
  readonly at: number
}

export interface PlanItem {
  readonly content: string
  readonly status: string
  readonly priority: string
  readonly position: number
}

export interface Receipt {
  readonly attemptID: string
  readonly generation: number
  readonly state: string
  readonly startedAt: number
  readonly declaredPlan: readonly PlanItem[]
  readonly checks: readonly Check[]
  readonly policies: readonly PolicyDecision[]
  readonly servedBy: readonly string[]
  readonly children: readonly string[]
}

export interface Interface {
  readonly forSession: (sessionID: SessionSchema.ID) => Effect.Effect<Receipt | undefined>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/SessionReceipt") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service

    const forSession = Effect.fn("SessionReceipt.forSession")(function* (sessionID: SessionSchema.ID) {
      const attempt = yield* db
        .select({
          attemptID: SessionExecutionTable.attempt_id,
          generation: SessionExecutionTable.generation,
          state: SessionExecutionTable.state,
          startedAt: SessionExecutionTable.started_at,
          servedBy: SessionExecutionTable.served_by,
        })
        .from(SessionExecutionTable)
        .where(eq(SessionExecutionTable.session_id, sessionID))
        .get()
        .pipe(Effect.orDie)
      if (!attempt) return undefined

      const declaredPlan = yield* db
        .select({
          content: TodoSnapshotTable.content,
          status: TodoSnapshotTable.status,
          priority: TodoSnapshotTable.priority,
          position: TodoSnapshotTable.position,
        })
        .from(TodoSnapshotTable)
        .where(eq(TodoSnapshotTable.attempt_id, attempt.attemptID))
        .orderBy(asc(TodoSnapshotTable.position))
        .all()
        .pipe(Effect.orDie)

      const checks = yield* db
        .select({
          label: SessionQualityCheckTable.label,
          command: SessionQualityCheckTable.command,
          outcome: SessionQualityCheckTable.outcome,
          exitCode: SessionQualityCheckTable.exit_code,
          timedOut: SessionQualityCheckTable.timed_out,
          durationMs: SessionQualityCheckTable.duration_ms,
          at: SessionQualityCheckTable.time_created,
        })
        .from(SessionQualityCheckTable)
        .where(
          and(
            eq(SessionQualityCheckTable.session_id, sessionID),
            gte(SessionQualityCheckTable.time_created, attempt.startedAt),
          ),
        )
        .orderBy(asc(SessionQualityCheckTable.time_created))
        .all()
        .pipe(Effect.orDie)

      const policies = yield* db
        .select({
          toolCallID: SessionPolicyDecisionTable.tool_call_id,
          tool: SessionPolicyDecisionTable.tool,
          decision: SessionPolicyDecisionTable.decision,
          detail: SessionPolicyDecisionTable.detail,
          providers: SessionPolicyDecisionTable.providers,
          patched: SessionPolicyDecisionTable.patched,
          at: SessionPolicyDecisionTable.time_created,
        })
        .from(SessionPolicyDecisionTable)
        .where(
          and(
            eq(SessionPolicyDecisionTable.session_id, sessionID),
            gte(SessionPolicyDecisionTable.time_created, attempt.startedAt),
          ),
        )
        .orderBy(asc(SessionPolicyDecisionTable.time_created))
        .all()
        .pipe(Effect.orDie)

      const children = yield* db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(eq(SessionTable.parent_id, sessionID))
        .orderBy(asc(SessionTable.id))
        .all()
        .pipe(Effect.orDie)

      return {
        attemptID: attempt.attemptID,
        generation: attempt.generation,
        state: attempt.state,
        startedAt: attempt.startedAt,
        declaredPlan,
        checks: checks.map((row) => ({ ...row, timedOut: Boolean(row.timedOut) })),
        policies: policies.map((row) => ({
          toolCallID: row.toolCallID,
          tool: row.tool,
          decision: row.decision,
          detail: row.detail,
          providers: row.providers,
          ...(row.patched === null ? {} : { patched: row.patched }),
          at: row.at,
        })),
        servedBy: decodeServingIdentities(attempt.servedBy),
        children: children.map((row) => row.id),
      } satisfies Receipt
    })

    return Service.of({ forSession })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
