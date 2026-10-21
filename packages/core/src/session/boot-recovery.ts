export * as SessionBootRecovery from "./boot-recovery"

import { and, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm"
import { Clock, Duration, Effect, Schedule, Semaphore } from "effect"
import { Log } from "@novaclaw/schema/log"
import type { Database } from "../database/database"
import { StallTaxonomy } from "../observability/stall-taxonomy"
import { EFFECTIVE_CONFIG_DEFAULTS, resolveSessionConfig } from "./config-resolve"
import type { SessionExecution } from "./execution"
import type { SessionExecutionAttempt } from "./execution-attempt"
import { SessionInput } from "./input"
import { SessionSchema } from "./schema"
import { StopMark } from "./stop-mark"
import { SessionExecutionTable, SessionTable } from "./sql"
import type { SessionStore } from "./store"
import { Steering } from "./steering"


export const STALE_AFTER_MS = 30_000

const RESWEEP_INTERVAL = Duration.seconds(10)

const RESWEEP_PASSES = 7

export const sweepStaleOnce = (attempts: SessionExecutionAttempt.Interface) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    return yield* attempts.recoverStale(now - STALE_AFTER_MS)
  })

const descendantsFirst = Effect.fn("SessionBootRecovery.descendantsFirst")(function* (input: {
  readonly sessionIDs: readonly SessionSchema.ID[]
  readonly parentOf?: (sessionID: SessionSchema.ID) => Effect.Effect<SessionSchema.ID | undefined, unknown>
}) {
  const ordered = [...input.sessionIDs]
  if (!input.parentOf) return ordered

  const parents = new Map<SessionSchema.ID, SessionSchema.ID | undefined>()
  for (const sessionID of ordered)
    parents.set(sessionID, yield* input.parentOf(sessionID).pipe(Effect.catchCause(() => Effect.succeed(undefined))))
  const recoveredIDs = new Set(ordered)
  const depth = (id: SessionSchema.ID, visiting = new Set<SessionSchema.ID>()): number => {
    if (visiting.has(id)) return 0
    const parent = parents.get(id)
    if (parent === undefined || !recoveredIDs.has(parent)) return 0
    return 1 + depth(parent, new Set([...visiting, id]))
  }
  return ordered.sort((a, b) => depth(b) - depth(a))
})

export const holdStopped = (input: {
  readonly db: Database.Interface["db"]
  readonly adopt: (sessionID: SessionSchema.ID) => Effect.Effect<void, unknown>
}) =>
  Effect.fn("SessionBootRecovery.holdStopped")(function* (sessionID: SessionSchema.ID) {
    if (!(yield* StopMark.stoppedByPerson(input.db, sessionID))) return yield* input.adopt(sessionID)
    yield* Log.event("session.boot.recovery.held", {
      "session.id": sessionID,
      "session.reason": "stopped",
    })
  })

export const adoptRecovered = (input: {
  readonly db: Database.Interface["db"]
  readonly recovered: readonly SessionExecutionAttempt.Recovered[]
  readonly adopt: (sessionID: SessionSchema.ID) => Effect.Effect<void, unknown>
  readonly parentOf?: (sessionID: SessionSchema.ID) => Effect.Effect<SessionSchema.ID | undefined, unknown>
}) =>
  Effect.gen(function* () {
    const ordered = yield* descendantsFirst({
      sessionIDs: input.recovered.map((entry) => entry.sessionID),
      parentOf: input.parentOf,
    })
    if (ordered.length === 0) return 0
    const resumable: SessionSchema.ID[] = []
    for (const sessionID of ordered) {
      const authority = yield* Steering.resume(input.db, sessionID, {
        reason: "boot-recovery",
        hasWork: true,
      })
      if (authority.allowed) resumable.push(sessionID)
    }
    if (resumable.length === 0) {
      yield* Log.event("session.boot.recovery.held", {
        "session.id": ordered[0]!,
        "session.reason": "not-resumable",
      })
      return 0
    }
    StallTaxonomy.recordRecovery("session.interrupted.resumed")
    yield* Log.event("session.interrupted.resumed", {
      "session.resumed": resumable.length,
      "session.paused": input.recovered.length - resumable.length,
    })
    for (const sessionID of resumable) yield* input.adopt(sessionID).pipe(Effect.catchCause(() => Effect.void))
    return resumable.length
  })

export const recoverStaleLeases = (
  attempts: SessionExecutionAttempt.Interface,
  onRecovered?: (recovered: readonly SessionExecutionAttempt.Recovered[]) => Effect.Effect<unknown>,
) =>
  sweepStaleOnce(attempts).pipe(
    Effect.flatMap((recovered) =>
      recovered.length === 0
        ? Effect.void
        : Effect.sync(() => StallTaxonomy.recordRecovery("session.lease.stale.recovered")).pipe(
            Effect.andThen(Log.event("session.lease.stale.recovered", { "session.recovered": recovered.length })),
            Effect.andThen(onRecovered ? onRecovered(recovered) : Effect.void),
          ),
    ),
    Effect.repeat(Schedule.spaced(RESWEEP_INTERVAL).pipe(Schedule.take(RESWEEP_PASSES))),
  )

export const ABANDONED_AFTER_MS = 15 * 60_000

export const RECONCILE_INTERVAL = Duration.seconds(60)

export const reconcileAbandoned = (input: {
  readonly db: Database.Interface["db"]
  readonly store: SessionStore.Interface
  readonly attempts: SessionExecutionAttempt.Interface
  readonly adopt: (sessionID: SessionSchema.ID) => Effect.Effect<void, unknown>
}) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const recovered = yield* input.attempts.recoverStale(now - ABANDONED_AFTER_MS)
    if (recovered.length === 0) return 0
    StallTaxonomy.recordRecovery("session.lease.stale.recovered")
    yield* Log.event("session.lease.stale.recovered", { "session.recovered": recovered.length })
    return yield* adoptRecovered({
      db: input.db,
      recovered,
      adopt: holdStopped({ db: input.db, adopt: input.adopt }),
      parentOf: (sessionID) =>
        input.store.get(sessionID).pipe(Effect.map((session) => session?.parentID as SessionSchema.ID | undefined)),
    })
  }).pipe(Effect.catchCause(() => Effect.succeed(0)))

export const wakeAbandonedInput = Effect.fn("SessionBootRecovery.wakeAbandonedInput")(function* (input: {
  readonly db: Database.Interface["db"]
  readonly store: SessionStore.Interface
  readonly adopt: (sessionID: SessionSchema.ID) => Effect.Effect<void, unknown>
  readonly candidates?: readonly AbandonedSession[]
}) {
  const candidates =
    input.candidates ??
    (yield* abandonedSessions({
      db: input.db,
    }))
  const admittedWork = new Map(candidates.map((candidate) => [candidate.sessionID, candidate.hasWork]))
  const sessions = yield* descendantsFirst({
    sessionIDs: candidates.map((candidate) => candidate.sessionID),
    parentOf: (sessionID) =>
      input.store.get(sessionID).pipe(Effect.map((session) => session?.parentID as SessionSchema.ID | undefined)),
  })
  if (sessions.length === 0) return 0
  let woken = 0
  let handedOff = 0
  for (const sessionID of sessions) {
    const config = yield* resolveSessionConfig(EFFECTIVE_CONFIG_DEFAULTS, sessionID, (id) =>
      input.store.get(id as SessionSchema.ID),
    ).pipe(
      Effect.catchCause(() => Effect.succeed(undefined)),
    )
    if (config?.responder === "operator") {
      handedOff++
      continue
    }
    if (config?.shortChat) {
      const pendingQueue = yield* SessionInput.hasPending(input.db, sessionID, "queue")
      const recovery = yield* input.db.select({ recovery: SessionExecutionTable.provider_recovery })
        .from(SessionExecutionTable).where(eq(SessionExecutionTable.session_id, sessionID)).get().pipe(Effect.orDie)
      if (!pendingQueue && recovery?.recovery == null && admittedWork.get(sessionID) !== true) continue
    }
    const authority = yield* Steering.resume(input.db, sessionID, {
      reason: "boot-queued-input",
      ...(admittedWork.get(sessionID) === true ? { hasWork: true } : {}),
    })
    if (!authority.allowed) {
      const pendingQueue = yield* SessionInput.hasPending(input.db, sessionID, "queue")
      if (!pendingQueue) continue
    }
    yield* input.adopt(sessionID).pipe(Effect.catchCause(() => Effect.void))
    woken++
  }
  yield* Log.event("session.input.abandoned.resumed", {
    "session.resumed": woken,
    "session.handedOff": handedOff,
  })
  return woken
})

export interface AbandonedSession {
  readonly sessionID: SessionSchema.ID
  readonly hasWork?: true
}

export const abandonedSessions = Effect.fn("SessionBootRecovery.abandonedSessions")(function* (input: {
  readonly db: Database.Interface["db"]
}) {
  const pending = yield* SessionInput.sessionsWithPendingQueue(input.db)
  const strandedRecovery = yield* input.db
    .select({ sessionID: SessionExecutionTable.session_id })
    .from(SessionExecutionTable)
    .where(and(eq(SessionExecutionTable.state, "settled"), isNotNull(SessionExecutionTable.provider_recovery)))
    .all()
    .pipe(Effect.orDie)
  const strandedInterrupted = yield* input.db
    .select({ sessionID: SessionExecutionTable.session_id })
    .from(SessionExecutionTable)
    .where(
      and(
        inArray(SessionExecutionTable.state, ["paused", "failed", "interrupted", "recovering"]),
        or(isNull(SessionExecutionTable.failure_class), ne(SessionExecutionTable.failure_class, "interrupt")),
      ),
    )
    .all()
    .pipe(Effect.orDie)
  const strandedUnfinished = yield* input.db
    .select({ sessionID: SessionExecutionTable.session_id })
    .from(SessionExecutionTable)
    .innerJoin(SessionTable, eq(SessionTable.id, SessionExecutionTable.session_id))
    .where(and(
      eq(SessionExecutionTable.state, "settled"),
      isNull(SessionTable.result),
      isNull(SessionTable.time_archived),
      inArray(SessionTable.type, ["interactive", "sub-agent", "goal-oriented"]),
      or(isNull(SessionTable.short_chat), eq(SessionTable.short_chat, false)),
    ))
    .all()
    .pipe(Effect.orDie)
  const candidates = new Map<SessionSchema.ID, true | undefined>()
  for (const sessionID of pending) candidates.set(sessionID, true)
  for (const row of strandedRecovery) candidates.set(row.sessionID, true)
  for (const row of strandedInterrupted) candidates.set(row.sessionID, true)
  for (const row of strandedUnfinished)
    if (!candidates.has(row.sessionID)) candidates.set(row.sessionID, undefined)
  return [...candidates].map(([sessionID, hasWork]) =>
    hasWork === true ? { sessionID, hasWork } : { sessionID },
  )
})

export const start = (input: {
  readonly db: Database.Interface["db"]
  readonly store: SessionStore.Interface
  readonly attempts: SessionExecutionAttempt.Interface
  readonly execution: SessionExecution.Interface
}) =>
  Effect.gen(function* () {
    const recoveryLane = yield* Semaphore.make(1)
    const adopt = holdStopped({ db: input.db, adopt: input.execution.adopt })
    const abandoned = yield* abandonedSessions({ db: input.db }).pipe(
      Effect.catchCause(() => Effect.succeed([] as readonly AbandonedSession[])),
    )
    yield* Effect.forkScoped(
      recoverStaleLeases(input.attempts, (recovered) =>
        Effect.gen(function* () {
          yield* recoveryLane.withPermits(1)(
            adoptRecovered({
              db: input.db,
              recovered,
              adopt,
              parentOf: (sessionID) =>
                input.store
                  .get(sessionID)
                  .pipe(Effect.map((session) => session?.parentID as SessionSchema.ID | undefined)),
            }),
          )
        }),
      ).pipe(Effect.ignore),
    )
    yield* Effect.forkScoped(
      recoveryLane
        .withPermits(1)(wakeAbandonedInput({ db: input.db, store: input.store, adopt, candidates: abandoned }))
        .pipe(Effect.ignore),
    )
  })
