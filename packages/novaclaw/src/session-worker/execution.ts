export * as SessionExecutionWorker from "./execution"

import { WorkerFailureStreak } from "./failure-streak"
import { Cause, DateTime, Duration, Effect, Exit, Layer, Schedule } from "effect"
import { SessionStatusEvent } from "@novaclaw/schema/session-status-event"
import { AgentV2 } from "@novaclaw/core/agent"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { OfficerCap } from "@novaclaw/core/agent/officer-cap"
import { Config } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Database } from "@novaclaw/core/database/database"
import { makeGlobalNode } from "@novaclaw/core/effect/app-node"
import { EventV2 } from "@novaclaw/core/event"
import { StallTaxonomy } from "@novaclaw/core/observability/stall-taxonomy"
import { Log } from "@novaclaw/schema/log"
import { errorChain } from "@novaclaw/core/util/error"
import { SessionPatch } from "@novaclaw/core/session/patch"
import { Location } from "@novaclaw/core/location"
import { AgentRetire } from "@novaclaw/core/agent/retire"
import { LocationServiceMap } from "@novaclaw/core/location-service-map"
import { Access } from "@novaclaw/core/access"
import { ContextManager } from "@novaclaw/core/session/context-manager"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionBootRecovery } from "@novaclaw/core/session/boot-recovery"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import { SessionEvent } from "@novaclaw/core/session/event"
import { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { SessionCompletion } from "@novaclaw/core/session/completion"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionInput } from "@novaclaw/core/session/input"
import { SessionRunCoordinator } from "@novaclaw/core/session/run-coordinator"
import { SessionRunner } from "@novaclaw/core/session/runner"
import * as SessionScratchFolder from "./scratch-folder"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionInterruptNotice } from "@novaclaw/core/session/interrupt-notice"
import { SessionPresence } from "@novaclaw/core/session/presence"
import { SessionStore } from "@novaclaw/core/session/store"
import { BashJobs } from "@novaclaw/core/tool/bash-jobs"
import os from "node:os"
import path from "node:path"
import { Global } from "@novaclaw/core/global"
import { SessionWorkerCommand } from "./command"
import { StallWatch } from "./stall-watch"
import { SessionWorkerAdmission } from "./admission"
import { SessionWorkerDeviceBridge } from "./device-bridge"
import { SessionWorkerEventBridge } from "./event-bridge"
import { SessionWorkerExecutionBridge } from "./execution-bridge"
import { SessionWorkerInteractionBridge } from "./interaction-bridge"
import { SessionWorkerLocalModelBridge } from "./local-model-bridge"
import { SessionWorkerDriveStateBridge } from "./drive-state-bridge"
import { SessionDriveState } from "@novaclaw/core/session/runner/drive-state"
import { DeviceLink } from "@novaclaw/core/device-link/device-link"
import { DeviceLinkRegistry } from "@novaclaw/core/device-link/device-link-registry"
import { SessionWorkerLinkBridge } from "./link-bridge"
import { LocalModelManager } from "@novaclaw/core/local-model-manager"
import { LocalModelRuntime } from "@/local-model/runtime"
import * as SessionWorkerSupervisor from "./supervisor"
import { ColleagueHandoff } from "@novaclaw/core/session/colleague-handoff"
import { ensureLiveChat } from "@novaclaw/core/session"
import { ProjectV2 } from "@novaclaw/core/project"
import { SessionLocationRecovery } from "@novaclaw/core/session/location-recovery"
import { SessionWorkerLocation } from "./location"
import { WorkerRegistry } from "@/storage/worker-registry"
import { configuredWorkerLimitBytes } from "@/storage/worker-budget"
import { SessionEffectiveConfig } from "@novaclaw/core/session/effective-config"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { WorkProjects } from "@novaclaw/core/work-project/store"

export const failureDetail = (outcome: SessionWorkerSupervisor.Outcome): string => {
  switch (outcome.type) {
    case "failed":
      return `${outcome.classification}${outcome.detail ? `: ${outcome.detail}` : ""}`
    case "memory-limit":
      return `session worker exceeded its memory limit (${Math.ceil(outcome.heldBytes / MIB)} MiB ${
        outcome.metric === "commit" ? "committed" : "resident"
      }; ${Math.ceil(outcome.limitBytes / MIB)} MiB allowed)`
    case "protocol-error":
      return `session worker protocol error: ${outcome.detail}`
    case "exited":
      return `session worker exited with code ${outcome.code}`
    case "signaled":
      return `session worker was killed by signal ${outcome.signal}`
    case "start-timeout":
      return "session worker did not report ready before its startup deadline"
    case "heartbeat-timeout":
      if (outcome.loopSilent)
        return (
          `session worker's event loop stopped for ${Math.ceil(outcome.silenceMs / 1_000)} seconds: its own ` +
          `liveness marker on stderr, which does not use the protocol, was silent for the same stretch, and ` +
          `so was its one-second heartbeat (last heard from it: ${outcome.lastHeard}, ` +
          `${Math.ceil(outcome.lastHeardAgoMs / 1_000)} seconds before that). A loop that is not running ` +
          `timers is not thinking or working, so it stopped rather than being killed mid-task` +
          (outcome.evidence === undefined ? "" : `. ${outcome.evidence}`)
        )
      return (
        `session worker stopped responding for ${Math.ceil(outcome.silenceMs / 1_000)} seconds ` +
        `(maximum ${Math.ceil(outcome.limitMs / 1_000)} seconds); its one-second heartbeat did not reach ` +
        `the host (last heard from it: ${outcome.lastHeard}, ${Math.ceil(outcome.lastHeardAgoMs / 1_000)} ` +
        `seconds before that; the longest gap between its beats that it had survived was ` +
        `${outcome.worstBeatGapMs}ms). Either its event loop stopped or its protocol write stalled — ` +
        `the \`[beat-probe]\` marker on the worker's stderr is what tells those apart` +
        (outcome.evidence === undefined ? "" : `. ${outcome.evidence}`)
      )
    case "command-launch-timeout":
      return (
        `command ${outcome.callID} failed to confirm launch within ${Math.ceil(outcome.limitMs / 1_000)} seconds; ` +
        `the worker stopped responding during command preflight, so nothing was confirmed running`
      )
    case "stale-message":
      return "session worker sent a message for a superseded execution"
    case "interrupted":
      return "session worker was interrupted"
    case "settled":
      return "session worker finished its drain"
    case "yielded":
      return "session worker yielded at a completed turn boundary"
    default:
      return `session worker ${outcome satisfies never}`
  }
}

const MIB = 1024 * 1024

export const workerRetryDelayMs = (failureCount: number) =>
  Math.min(600_000, 2_000 * 2 ** Math.min(18, Math.max(0, failureCount - 1)))

export const folderSubstitutedNotice = (missing: string, scratch: string) =>
  `⚠️ This session's working folder is no longer there, so it is now running in a temporary scratch folder. ` +
  `Your work continues, but it is not where you left it: files this session creates land in the scratch folder ` +
  `until you point the session somewhere else.

Missing folder: ${missing}
Scratch folder: ${scratch}`

export const layer = Layer.effect(
  SessionExecution.Service,
  Effect.gen(function* () {
    const store = yield* SessionStore.Service
    const locations = yield* LocationServiceMap.Service
    const events = yield* EventV2.Service
    const attempts = yield* SessionExecutionAttempt.Service
    const scheduler = yield* SessionScheduler.Service
    const presence = yield* SessionPresence.Service
    const database = yield* Database.Service
    const agentConfig = yield* AgentConfigStore.Service
    const effectiveConfig = yield* SessionEffectiveConfig.Service
    const settings = yield* SettingsConfigStore.Service
    const projects = yield* ProjectV2.Service
    const localModels = yield* LocalModelManager.Service
    const driveState = yield* SessionDriveState.Service
    const deviceLink = yield* DeviceLink.Service
    const workProjects = yield* WorkProjects.Service
    const held = (sessionID: SessionSchema.ID) =>
      Effect.gen(function* () {
        const agent = yield* WorkProjects.owner(database.db, sessionID)
        const paused = agent !== undefined && (yield* AgentConfigStore.paused(agentConfig)).has(agent)
        if (!paused && !(yield* WorkProjects.held(database.db, sessionID))) return false
        const attempt = yield* attempts.get(sessionID)
        if (attempt) yield* SessionExecutionAttempt.pause(database.db, attempt)
        yield* events.publish(SessionStatusEvent.Status, { sessionID, status: { type: "idle" } }).pipe(Effect.ignore)
        return true
      })
    const ownerID = `server_${crypto.randomUUID()}`
    const liveWorkers = new Map<
      SessionSchema.ID,
      { lease: SessionExecutionAttempt.Lease; handle: SessionWorkerSupervisor.Handle }
    >()
    const stopPropagating = ConfigStoreWrite.propagateTo((domains, except) => {
      for (const [sessionID, { lease, handle }] of liveWorkers) {
        if (String(sessionID) === except) continue
        handle.send({
          version: SessionWorkerProtocol.VERSION,
          type: "config-changed",
          sessionID: lease.sessionID,
          attemptID: lease.attemptID,
          generation: lease.generation,
          domains: [...domains],
        })
      }
    })
    yield* Effect.addFinalizer(() => Effect.sync(stopPropagating))
    const command = SessionWorkerCommand.current()
    const workerAdmission = yield* SessionWorkerAdmission.make()
    const unsubscribePresence = yield* events.listen((event) => {
      if (event.type !== SessionPresence.Event.Updated.type) return Effect.void
      const data = event.data as {
        sessionID: string
        presence: { viewers: readonly { kind: string }[] }
      }
      return store.get(SessionSchema.ID.make(data.sessionID)).pipe(
        Effect.flatMap((session) =>
          Effect.sync(() =>
            workerAdmission.reprioritize(
              data.sessionID,
              session?.agent === "nova"
                ? "governing"
                : SessionScheduler.hasHumanViewer(data.presence)
                  ? "interactive"
                  : "batch",
            ),
          ),
        ),
        Effect.ignore,
      )
    })
    yield* Effect.addFinalizer(() => unsubscribePresence)

    const coordinator: SessionRunCoordinator.Coordinator<SessionSchema.ID, SessionRunner.RunError> = yield* SessionRunCoordinator.make<SessionSchema.ID, SessionRunner.RunError>({
      drain: Effect.fnUntraced(function* (sessionID: SessionSchema.ID, force) {
        const stored = yield* store.get(sessionID)
        if (!stored) return yield* Effect.die(`Session not found: ${sessionID}`)
        if (stored.time?.archived !== undefined) return
        if ((yield* SessionInput.settlePassiveInputs(database.db, events, sessionID)) === "human") return
        if (yield* held(sessionID)) return

        const effective = SessionScratchFolder.workingDirectory(sessionID, stored.location.directory)
        if (effective !== stored.location.directory) {
          yield* Log.event("session.folder.substituted", {
            "session.id": sessionID,
            "session.folder.missing": stored.location.directory,
            "session.folder.scratch": effective,
          })
          yield* events
            .publish(SessionEvent.Synthetic, {
              sessionID,
              messageID: SessionMessage.ID.create(),
              timestamp: yield* DateTime.now,
              text: folderSubstitutedNotice(stored.location.directory, effective),
            })
            .pipe(Effect.ignore)
          yield* SessionLocationRecovery.record(database.db, sessionID, stored.location.directory)
          yield* SessionPatch.patchSessionRecord(
            { db: database.db, events },
            sessionID,
            (info: SessionSchema.Info) => ({
              ...info,
              location: Location.Ref.make({
                directory: effective,
                ...(info.location.workspaceID ? { workspaceID: info.location.workspaceID } : {}),
              }),
            }),
          )
        }
        const session = effective === stored.location.directory ? stored : ((yield* store.get(sessionID)) ?? stored)

        const currentPresence = yield* presence.get(sessionID)
        let seatRetained = false
        return yield* workerAdmission.run(
          {
            sessionID: String(sessionID),
            priority:
              session.agent === "nova"
                ? "governing"
                : SessionScheduler.hasHumanViewer(currentPresence)
                  ? "interactive"
                  : "batch",
          },
          Effect.gen(function* () {
            if (yield* held(sessionID)) return
            const located = locations.get(session.location)
            const location = yield* SessionWorkerLocation.resolve(located)
            const publishStatus = (status: SessionStatusEvent.Info) =>
              events.publish(SessionStatusEvent.Status, { sessionID, status }, { location }).pipe(Effect.ignore)
            yield* publishStatus({ type: "busy" })

            const runLocated = <A, E, R>(effect: Effect.Effect<A, E, R>, signal: AbortSignal) =>
              Effect.runPromise(effect.pipe(Effect.provide(located)) as Effect.Effect<A, E>, { signal })
            const noteInterrupted = SessionInterruptNotice.publish({ events, store, sessionID, located })
            const publishSettledStatus = Effect.gen(function* () {
              const latest = yield* store.get(sessionID).pipe(Effect.orElseSucceed(() => undefined))
              yield* publishStatus({ type: latest?.result === undefined ? "idle" : "exited" })
            })

            const previous = yield* attempts.get(sessionID)
            let resumeForced = force || previous?.state === "paused" || previous?.state === "starting"
            const streak = WorkerFailureStreak.make()
            for (;;) {
              if (yield* held(sessionID)) return
              const lease = yield* attempts.start(sessionID, ownerID)
              const memoryLimitBytes = configuredWorkerLimitBytes(yield* settings.all())
              const workerInput: SessionWorkerSupervisor.Input = {
                command: command.command,
                env: command.env,
                lease,
                directory: session.location.directory,
                workspaceID: session.location.workspaceID,
                force: resumeForced,
                memoryLimitBytes,
                reapRecordFile: path.join(Global.Path.log, "worker-reaps.jsonl"),
                stallRecordFile: path.join(Global.Path.log, StallWatch.RECORD_FILE),
                onHeartbeat: (message, signal) =>
                  Effect.runPromise(SessionWorkerExecutionBridge.heartbeat({ attempts, lease, message }), { signal }),
                onPublishEvent: (message, signal) =>
                  Effect.runPromise(SessionWorkerEventBridge.publish({ events, attempts, lease, location, message }), {
                    signal,
                  }),
                onDeviceRequest: (message, signal) =>
                  Effect.runPromise(
                    presence.get(sessionID).pipe(
                      Effect.flatMap((snapshot) =>
                        settings.all().pipe(
                          Effect.orElseSucceed(() => ({}) as Record<string, unknown>),
                          Effect.flatMap((all) =>
                            SessionWorkerDeviceBridge.handle({
                              scheduler,
                              lease,
                              message,
                              focused:
                                all["interactive_priority"] !== false &&
                                SessionScheduler.hasForegroundPriority(session.agent, snapshot),
                            }),
                          ),
                        ),
                      ),
                    ),
                    { signal },
                  ),
                onInteractionRequest: (message, signal) =>
                  runLocated(
                    Effect.gen(function* () {
                      const roster = yield* AgentV2.Service
                      const config = yield* Config.Service
                      return yield* SessionWorkerInteractionBridge.handle({
                        projects: workProjects,
                        projectActor: () =>
                          store
                            .get(sessionID)
                            .pipe(
                              Effect.map((session) => (session?.parentID === undefined ? session?.agent : undefined)),
                            ),
                        access: yield* Access.Service,
                        colleague: ColleagueHandoff.fromParts({
                          db: database.db,
                          events,
                          session: (id) => store.get(id),
                          store: agentConfig,
                          chat: (colleague) =>
                            ensureLiveChat(
                              {
                                db: database.db,
                                events,
                                projects,
                                store,
                                agentConfigs: agentConfig,
                              },
                              AgentV2.ID.make(colleague),
                            ),
                          refresh: ConfigStoreWrite.refreshDomain("agents"),
                          roster: roster.all(),
                          maxOfficers: config
                            .entries()
                            .pipe(
                              Effect.map(
                                (entries) => Config.latest(entries, "max_officers") ?? OfficerCap.DEFAULT_MAX_OFFICERS,
                              ),
                            ),
                          paused: (colleague) =>
                            roster
                              .all()
                              .pipe(
                                Effect.map((all) => all.find((one) => String(one.id) === colleague)?.paused === true),
                              ),
                          takenNames: roster
                            .all()
                            .pipe(Effect.map((all) => all.flatMap((one) => [String(one.id), one.name ?? ""]))),
                          wake: (id) => coordinator.wake(id).pipe(Effect.as(true)),
                          forget: (colleague) =>
                            AgentRetire.everything({
                              db: database.db,
                              events,
                              agent: colleague,
                              at: Date.now(),
                            }),
                        }),
                        lease,
                        message,
                      })
                    }),
                    signal,
                  ),
                onLocalModelRequest: (message, signal) =>
                  Effect.runPromise(SessionWorkerLocalModelBridge.handle({ manager: localModels, lease, message }), {
                    signal,
                  }),
                onDriveStateRequest: (message, signal) =>
                  Effect.runPromise(SessionWorkerDriveStateBridge.handle({ store: driveState, lease, message }), {
                    signal,
                  }),
                onLinkRequest: (message, signal) =>
                  Effect.runPromise(SessionWorkerLinkBridge.handle({ link: deviceLink, lease, message }), { signal }),
                onExecutionRequest: (message, signal) =>
                  Effect.runPromise(
                    SessionWorkerExecutionBridge.handle({
                      attempts,
                      lease,
                      message,
                      cooperate: () =>
                        workerAdmission.shouldYield(String(sessionID))
                          ? SessionExecutionAttempt.requeue(database.db, lease)
                          : Effect.succeed(false),
                      contextUpdated: (update) =>
                        ContextManager.publishUpdate(
                          database.db,
                          events,
                          { sessionID, messageID: update.messageID, timestamp: update.timestamp, text: update.text },
                          update.snapshot,
                        ),
                    }),
                    { signal },
                  ),
                onConfigChanged: (domains) =>
                  void Effect.runPromise(ConfigStoreWrite.receive(domains, String(sessionID))).catch(() => undefined),
                onExit: (exited) => {
                  seatRetained = SessionWorkerDeviceBridge.retainsSeat(exited)
                  return Effect.runPromise(
                    SessionWorkerDeviceBridge.reclaim(scheduler, lease, exited).pipe(
                      Effect.ensuring(driveState.unpin(sessionID)),
                    ),
                  )
                },
              }
              yield* driveState.pin(sessionID)
              const spawned = yield* Effect.try({
                try: () => SessionWorkerSupervisor.spawn(workerInput),
                catch: (error) => (error instanceof Error ? error : new Error(String(error))),
              }).pipe(Effect.exit)
              if (Exit.isFailure(spawned)) yield* driveState.unpin(sessionID)
              let outcome: SessionWorkerSupervisor.Outcome
              if (Exit.isFailure(spawned)) {
                const error = Cause.squash(spawned.cause)
                outcome = {
                  type: "failed",
                  classification: "worker-start",
                  detail: errorChain(error),
                }
              } else {
                const releaseWorker = WorkerRegistry.register({
                  pid: spawned.value.pid,
                  sessionID: String(sessionID),
                  at: Date.now(),
                })
                liveWorkers.set(sessionID, { lease, handle: spawned.value })
                const releaseLiveWorker = () => {
                  const current = liveWorkers.get(sessionID)
                  if (current?.lease.attemptID === lease.attemptID && current.lease.generation === lease.generation)
                    liveWorkers.delete(sessionID)
                }
                outcome = yield* Effect.promise(() => spawned.value.result).pipe(
                  Effect.ensuring(
                    Effect.gen(function* () {
                      releaseWorker()
                      releaseLiveWorker()
                      yield* BashJobs.interruptSessions(database.db, [String(sessionID)])
                    }),
                  ),
                  Effect.onInterrupt(() =>
                    Effect.promise(() => spawned.value.interrupt()).pipe(
                      Effect.andThen(
                        Effect.gen(function* () {
                          const current = yield* attempts.get(sessionID)
                          if (
                            current?.attemptID !== lease.attemptID ||
                            current.generation !== lease.generation ||
                            current.failureClass !== "interrupt"
                          )
                            return
                          yield* SessionInterruptNotice.settleProvider({ events, attempts, lease, sessionID, located })
                          yield* noteInterrupted
                          yield* publishSettledStatus
                        }),
                      ),
                    ),
                  ),
                )
              }

              if (outcome.type === "yielded") {
                if (yield* held(sessionID)) return
                yield* Log.event("session.worker.yielded", { "session.id": sessionID })
                yield* coordinator.wake(sessionID)
                return
              }
              if (outcome.type === "settled") {
                if (yield* held(sessionID)) return
                const completionMode = yield* SessionCompletion.resolve(
                  { effectiveConfig, store, agentConfigs: agentConfig },
                  sessionID,
                )
                const settlement = yield* attempts.settle(lease, completionMode)
                if (settlement === "recovery-pending") {
                  yield* Log.event("session.settlement.refused.recovery", { "session.id": sessionID })
                  continue
                }
                if (settlement === "superseded") return
                if (settlement === "committed") {
                  yield* publishSettledStatus
                  return
                }
                outcome = {
                  type: "failed",
                  classification: "unfinished-settlement",
                  detail: "The session worker returned without an accepted exit while work remained open",
                }
              }
              if (outcome.type === "interrupted") {
                const current = yield* attempts.get(sessionID)
                if (
                  current?.attemptID === lease.attemptID &&
                  current.generation === lease.generation &&
                  current.failureClass === "interrupt"
                ) {
                  yield* SessionInterruptNotice.settleProvider({ events, attempts, lease, sessionID, located })
                  yield* noteInterrupted
                  yield* publishSettledStatus
                  return
                }
                outcome = {
                  type: "failed",
                  classification: "interrupted-without-stop",
                  detail:
                    "The session worker was interrupted by something other than a stop, so this is recoverable process loss rather than a decision. The session continues in a fresh worker.",
                }
              }

              const detail = failureDetail(outcome)
              const cause = Log.fault(detail)
              const classification = outcome.type === "failed" ? outcome.classification : outcome.type
              StallTaxonomy.recordFailure({ cause, session: sessionID, classification })
              yield* Log.event("session.drain.failed", {
                "session.id": sessionID,
                "session.cause": cause,
                "session.classification": classification,
              })
              const decision = yield* attempts.recoverFailure(lease, { classification, detail })
              if (decision.outcome === "superseded") {
                const superseded = Log.fault("superseded: the current row belongs to a newer generation")
                StallTaxonomy.recordFailure({ cause: superseded, session: sessionID, classification: "superseded" })
                yield* Log.event("session.drain.failed", {
                  "session.id": sessionID,
                  "session.cause": superseded,
                  "session.classification": "superseded",
                })
                return
              }
              resumeForced = true
              if (outcome.type === "failed" && outcome.classification === "unfinished-settlement") {
                yield* events
                  .publish(
                    SessionEvent.Synthetic,
                    {
                      sessionID,
                      messageID: SessionMessage.ID.create(),
                      timestamp: yield* DateTime.now,
                      text: "The session stopped before its exit was accepted. NovaClaw is recovering the session.",
                    },
                    { location },
                  )
                  .pipe(Effect.ignore)
              }
              const info = yield* attempts.get(sessionID)
              const failureCount = streak.note(cause, info?.failureCount ?? 1)
              const retryDelay = workerRetryDelayMs(failureCount)
              const repeating = streak.repeating()
              yield* publishStatus({
                type: "retry",
                attempt: failureCount,
                next: Date.now() + retryDelay,
                message:
                  repeating !== undefined
                    ? WorkerFailureStreak.repeatingMessage(repeating, retryDelay)
                    : decision.decision.action === "continue"
                      ? "The session worker stopped after a safe checkpoint. Continuing in a fresh worker…"
                      : decision.decision.reason === "replay-safe-tool"
                        ? "The session worker stopped during a read-only tool. Retrying safely in a fresh worker…"
                        : "The session worker stopped before a side effect. Retrying in a fresh worker…",
              })
              yield* Effect.sleep(Duration.millis(retryDelay))
            }
          }).pipe(
            Effect.ensuring(
              Effect.suspend(() => (seatRetained ? scheduler.evict(sessionID, "exited") : Effect.void)),
            ),
          ),
        )
      }),
    })

    const interruptBranch = (sessionID: SessionSchema.ID, visited: Set<SessionSchema.ID>): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (visited.has(sessionID)) return
        visited.add(sessionID)
        yield* attempts.requestInterrupt(sessionID)
        yield* coordinator.interrupt(sessionID)
        yield* BashJobs.interruptSessions(database.db, [String(sessionID)])
        const children = yield* store.children(sessionID)
        yield* Effect.forEach(children, (childID) => interruptBranch(childID, visited), { concurrency: "unbounded" })
      })

    yield* Effect.forkScoped(
      SessionBootRecovery.reconcileAbandoned({
        db: database.db,
        store,
        attempts,
        adopt: coordinator.adopt,
      }).pipe(
        Effect.catchCause(() => Effect.void),
        Effect.repeat(Schedule.spaced(SessionBootRecovery.RECONCILE_INTERVAL)),
      ),
    )

    return SessionExecution.Service.of({
      active: coordinator.active,
      resume: coordinator.run,
      adopt: coordinator.adopt,
      wake: coordinator.wake,
      interrupt: (sessionID) => interruptBranch(sessionID, new Set()),
      stopping: coordinator.stopping,
      stopCommand: (sessionID, commandID, reason) =>
        Effect.gen(function* () {
          const current = liveWorkers.get(sessionID)
          if (current) {
            current.handle.send({
              version: SessionWorkerProtocol.VERSION,
              sessionID,
              attemptID: current.lease.attemptID,
              generation: current.lease.generation,
              type: "stop-command",
              commandID,
              reason,
            })
            return true
          }
          return (yield* BashJobs.interruptSessions(database.db, [String(sessionID)])) > 0
        }),
    })
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(SessionStore.defaultLayer),
  Layer.provide(SessionExecutionAttempt.defaultLayer),
)

export const node = makeGlobalNode({
  service: SessionExecution.Service,
  layer,
  deps: [
    SessionStore.node,
    LocationServiceMap.node,
    EventV2.node,
    SessionExecutionAttempt.node,
    SessionScheduler.node,
    SessionPresence.node,
    Database.node,
    AgentConfigStore.node,
    ProjectV2.node,
    SessionEffectiveConfig.node,
    SettingsConfigStore.node,
    LocalModelRuntime.managerNode,
    SessionDriveState.node,
    DeviceLinkRegistry.bridgeNode,
    WorkProjects.node,
  ],
})