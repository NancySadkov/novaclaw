import { Cause, Duration, Effect, Exit, Layer, Schedule } from "effect"
import { SessionStatusEvent } from "@novaclaw/schema/session-status-event"
import { Log } from "@novaclaw/schema/log"
import { Location } from "../../location"
import { LocationServiceMap } from "../../location-service-map"
import { makeGlobalNode } from "../../effect/app-node"
import { EventV2 } from "../../event"
import { SessionInterruptNotice } from "../interrupt-notice"
import { SessionRunCoordinator } from "../run-coordinator"
import { SessionRunner } from "../runner"
import { SessionSchema } from "../schema"
import { SessionStore } from "../store"
import { SessionExecution } from "../execution"
import { SessionExecutionAttempt } from "../execution-attempt"
import { SessionEffectiveConfig } from "../effective-config"
import { StallTaxonomy } from "../../observability/stall-taxonomy"
import { ProviderRetry } from "../runner/provider-retry"
import { SessionCompletion } from "../completion"
import { AgentConfigStore } from "../../agent-config-store"
import { Database } from "../../database/database"
import { StopMark } from "../stop-mark"

const HEARTBEAT_INTERVAL = Duration.seconds(5)

export const layer = Layer.effect(
  SessionExecution.Service,
  Effect.gen(function* () {
    const store = yield* SessionStore.Service
    const locations = yield* LocationServiceMap.Service
    const events = yield* EventV2.Service
    const attempts = yield* SessionExecutionAttempt.Service
    const effectiveConfig = yield* SessionEffectiveConfig.Service
    const agentConfigs = yield* AgentConfigStore.Service
    const { db } = yield* Database.Service
    const ownerID = `host_${crypto.randomUUID()}`
    const coordinator = yield* SessionRunCoordinator.make<SessionSchema.ID, SessionRunner.RunError>({
      drain: Effect.fnUntraced(function* (sessionID: SessionSchema.ID, force) {
        const session = yield* store.get(sessionID)
        if (!session) return yield* Effect.die(`Session not found: ${sessionID}`)
        if (session.time?.archived !== undefined) return
        const located = locations.get(session.location)
        const publishStatus = (status: SessionStatusEvent.Info) =>
          Location.Service.use((location) =>
            events.publish(
              SessionStatusEvent.Status,
              { sessionID, status },
              {
                location: new Location.Info({
                  directory: location.directory,
                  ...(location.workspaceID ? { workspaceID: location.workspaceID } : {}),
                  root: location.root,
                  origin: location.origin,
                }),
              },
            ),
          ).pipe(Effect.provide(located), Effect.ignore)
        const noteInterrupted = SessionInterruptNotice.publish({ events, store, sessionID, located })
        const completion = SessionCompletion.resolve({ effectiveConfig, store, agentConfigs }, sessionID)
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const lease = yield* attempts.start(sessionID, ownerID)
            yield* publishStatus({ type: "busy" })
            yield* attempts
              .heartbeat(lease)
              .pipe(Effect.repeat(Schedule.spaced(HEARTBEAT_INTERVAL)), Effect.forkScoped)
            const currentAttempt = {
              fence: { attemptID: lease.attemptID, generation: lease.generation },
              advance: (phase, checkpoint) => attempts.advance(lease, phase, checkpoint),
              toolDispatched: (receipt) => attempts.toolDispatched(lease, receipt),
              toolSettled: (callID) => attempts.toolSettled(lease, callID),
              providerStarted: (recovery) => attempts.providerStarted(lease, recovery),
              providerToolProtocol: () => attempts.providerToolProtocol(lease),
              providerSettled: (providerAttemptID) => attempts.providerSettled(lease, providerAttemptID),
              providerRecovery: () => attempts.providerRecovery(lease),
              servedBy: (fingerprint) => attempts.servedBy(lease, fingerprint),
            } satisfies SessionExecutionAttempt.CurrentInterface
            let resumeForced = force
            const runOnce = () =>
              SessionRunner.Service.use((runner) => runner.run({ sessionID, force: resumeForced })).pipe(
                Effect.provideService(SessionExecutionAttempt.Current, currentAttempt),
                Effect.provide(located),
                Effect.tapCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.void
                    : Effect.gen(function* () {
                        const detail = Log.fault(cause)
                        StallTaxonomy.recordFailure({
                          cause: detail,
                          session: sessionID,
                          classification: "runner-failure",
                        })
                        yield* Log.event("session.drain.failed", {
                          "session.id": sessionID,
                          "session.cause": detail,
                          "session.classification": "runner-failure",
                        })
                      }),
                ),
              )
            const recoveringRun: () => Effect.Effect<void, SessionRunner.RunError> = () =>
              runOnce().pipe(
                Effect.catchCause((cause) => {
                  if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
                  return Effect.gen(function* () {
                    const decision = yield* attempts.recoverFailure(lease, {
                      classification: "runner-failure",
                      detail: Cause.pretty(cause),
                    })
                    if (decision.outcome === "superseded") return
                    resumeForced = true
                    const failureCount = (yield* attempts.get(sessionID))?.failureCount ?? 1
                    const retryDelay = ProviderRetry.retryDelayMs(failureCount)
                    yield* publishStatus({
                      type: "retry",
                      attempt: failureCount,
                      next: Date.now() + retryDelay,
                      message: "The session runner stopped unexpectedly. Continuing automatically…",
                    })
                    yield* Effect.sleep(Duration.millis(retryDelay))
                    return yield* recoveringRun()
                  })
                }),
              )
            const drain: () => Effect.Effect<void, SessionRunner.RunError> = () =>
              recoveringRun().pipe(
                Effect.onExit((exit) =>
                  Exit.isSuccess(exit)
                    ? completion.pipe(Effect.flatMap((kind) => attempts.settle(lease, kind)))
                        .pipe(
                          Effect.flatMap((settlement) =>
                            settlement === "recovery-pending"
                              ? Log.event("session.settlement.refused.recovery", { "session.id": sessionID }).pipe(
                                  Effect.andThen(drain()),
                                )
                              : settlement === "unfinished"
                                ? Effect.gen(function* () {
                                    const decision = yield* attempts.recoverFailure(lease, {
                                      classification: "unfinished-settlement",
                                      detail: "The runner returned without an accepted exit while work remained open",
                                    })
                                    if (decision.outcome === "superseded") return
                                    resumeForced = true
                                    const failureCount = (yield* attempts.get(sessionID))?.failureCount ?? 1
                                    const retryDelay = ProviderRetry.retryDelayMs(failureCount)
                                    yield* publishStatus({
                                      type: "retry",
                                      attempt: failureCount,
                                      next: Date.now() + retryDelay,
                                      message: "The session stopped before exit was accepted. Continuing automatically…",
                                    })
                                    yield* Effect.sleep(Duration.millis(retryDelay))
                                    return yield* drain()
                                  })
                                : Effect.void,
                          ),
                        )
                    : Cause.hasInterruptsOnly(exit.cause)
                      ? Effect.gen(function* () {
                          const current = yield* attempts.get(sessionID)
                          if (
                            current?.attemptID !== lease.attemptID ||
                            current.generation !== lease.generation ||
                            current.failureClass !== "interrupt"
                          )
                            return
                          yield* SessionInterruptNotice.settleProvider({ events, attempts, lease, sessionID, located })
                          yield* noteInterrupted
                        })
                      : Effect.void,
                ),
              )
            return yield* drain().pipe(
              Effect.ensuring(
                Effect.gen(function* () {
                  if (!(yield* attempts.owns(lease))) return
                  const latest = yield* store.get(sessionID).pipe(Effect.orElseSucceed(() => undefined))
                  yield* publishStatus({ type: latest?.result === undefined ? "idle" : "exited" })
                }),
              ),
            )
          }),
        )
      }),
    })

    const interruptBranch = (sessionID: SessionSchema.ID, visited: Set<SessionSchema.ID>): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (visited.has(sessionID)) return
        visited.add(sessionID)
        yield* attempts.requestInterrupt(sessionID)
        yield* coordinator.interrupt(sessionID)
        const children = yield* store.children(sessionID)
        yield* Effect.forEach(children, (childID) => interruptBranch(childID, visited), {
          concurrency: "unbounded",
        })
      }).pipe(Effect.withSpan("SessionExecution.interruptBranch"))
    const interruptTree = (sessionID: SessionSchema.ID) => interruptBranch(sessionID, new Set())

    return SessionExecution.Service.of({
      active: coordinator.active,
      interrupt: interruptTree,
      stopping: coordinator.stopping,
      stopCommand: () => Effect.succeed(false),
      resume: coordinator.run,
      adopt: coordinator.adopt,
      wake: (sessionID) =>
        StopMark.stoppedByPerson(db, sessionID).pipe(
          Effect.flatMap((stopped) =>
            stopped
              ? Log.event("session.wake.held", { "session.id": sessionID, "session.reason": "stopped" }).pipe(Effect.asVoid)
              : coordinator.wake(sessionID),
          ),
        ),
    })
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(SessionStore.defaultLayer),
  Layer.provide(SessionExecutionAttempt.defaultLayer),
  Layer.provide(AgentConfigStore.defaultLayer),
)

export const node = makeGlobalNode({
  service: SessionExecution.Service,
  layer,
  deps: [
    SessionStore.node,
    SessionExecutionAttempt.node,
    SessionEffectiveConfig.node,
    AgentConfigStore.node,
    LocationServiceMap.node,
    EventV2.node,
    Database.node,
  ],
})

export * as SessionExecutionLocal from "./local"
