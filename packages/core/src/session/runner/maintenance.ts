export * as SessionMaintenance from "./maintenance"

import { Context, DateTime, Effect, Layer } from "effect"
import { Log } from "@novaclaw/schema/log"
import { Database } from "../../database/database"
import { EventV2 } from "../../event"
import { Snapshot } from "../../snapshot"
import { makeLocationNode } from "../../effect/app-node"
import { SessionChanges } from "../changes"
import { SessionMessageRead } from "../message-read"
import { SessionPatch } from "../patch"
import { SessionSchema } from "../schema"

export interface Interface {
  readonly postRun: (sessionID: SessionSchema.ID) => Effect.Effect<void>
  readonly markChangesIncomplete: (sessionID: SessionSchema.ID) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/SessionMaintenance") {}

const POSTRUN_SLOW_MS = 5_000

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const events = yield* EventV2.Service
    const snapshots = yield* Snapshot.Service

    const refreshChangesSummary = Effect.fn("SessionMaintenance.refreshChangesSummary")(function* (
      sessionID: SessionSchema.ID,
    ) {
      const messages = yield* SessionMessageRead.list(db, { sessionID, order: "asc" })
      const { from, to } = SessionChanges.boundaries(messages)
      if (!from || !to) return
      const diff = from === to ? [] : yield* snapshots.diff({ from: Snapshot.ID.make(from), to: Snapshot.ID.make(to) })
      const summary = SessionChanges.summary(diff, { from, to, complete: true })
      yield* SessionPatch.patchSessionRecord({ db, events }, sessionID, (info) =>
        SessionChanges.equal(info.summary, summary)
          ? undefined
          : SessionSchema.Info.make({
              ...info,
              summary,
              time: { ...info.time, updated: DateTime.makeUnsafe(Date.now()) },
            }),
      )
    })

    const markChangesIncompleteAttempt = Effect.fn("SessionMaintenance.markChangesIncomplete")(function* (
      sessionID: SessionSchema.ID,
    ) {
      yield* SessionPatch.patchSessionRecord({ db, events }, sessionID, (info) =>
        info.summary?.complete === false
          ? undefined
          : SessionSchema.Info.make({
              ...info,
              summary: SessionChanges.incomplete(info.summary),
            }),
      )
    })

    const bestEffort = <A, E>(
      event: "session.changes.refresh.failed",
      sessionID: SessionSchema.ID,
      effect: Effect.Effect<A, E, never>,
    ): Effect.Effect<void> =>
      effect.pipe(
        Effect.asVoid,
        Effect.catchCause((cause) => Log.event(event, { "session.id": sessionID, "session.cause": Log.fault(cause) })),
      )

    return Service.of({
      postRun: (sessionID) =>
        Effect.gen(function* () {
          const started = Date.now()
          const passes: Array<{ readonly stage: string; readonly ms: number }> = []
          const timed = Effect.fnUntraced(function* (stage: string, pass: Effect.Effect<void>) {
            const at = Date.now()
            yield* pass
            passes.push({ stage, ms: Date.now() - at })
          })
          yield* timed(
            "changes",
            bestEffort("session.changes.refresh.failed", sessionID, refreshChangesSummary(sessionID)),
          )
          const total = Date.now() - started
          if (total < POSTRUN_SLOW_MS) return
          const slowest = passes.toSorted((a, b) => b.ms - a.ms)[0]
          yield* Log.event("session.maintenance.postrun.slow", {
            "session.id": sessionID,
            "session.stage": slowest?.stage ?? "none",
            "session.stage.ms": slowest?.ms ?? 0,
            "session.maintenance.ms": total,
          })
        }),
      markChangesIncomplete: (sessionID) =>
        bestEffort("session.changes.refresh.failed", sessionID, markChangesIncompleteAttempt(sessionID)),
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Database.node, EventV2.node, Snapshot.node],
})