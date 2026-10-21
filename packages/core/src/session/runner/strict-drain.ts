export * as StrictDrain from "./strict-drain"

import { LLM, LLMEvent, Message, SystemPart, type LLMClientShape } from "@novaclaw/llm"
import { Cause, DateTime, Deferred, Duration, Effect, Fiber, Stream } from "effect"
import fs from "node:fs"
import { Log } from "@novaclaw/schema/log"
import { Database } from "../../database/database"
import { EventV2 } from "../../event"
import { Location } from "../../location"
import { ModelV2 } from "../../model"
import { ProviderV2 } from "../../provider"
import { HostExec } from "../../host-exec"
import { MessengerStore } from "../../messenger/store"
import { Offline } from "../../offline"
import { Snapshot } from "../../snapshot"
import type { RelativePath } from "../../schema"
import { JhStore } from "../../jh/store"
import type { JhEngine } from "../../jh/engine"
import { rootSessionType, stanceOf, type EffectiveConfig } from "../config-resolve"
import { OfficerHarness } from "../officer-harness"
import { SessionEvent } from "../event"
import { SessionExecutionAttempt } from "../execution-attempt"
import { SessionInput } from "../input"
import { SessionMessage } from "../message"
import { SessionPlan } from "../plan"
import type { SessionComponentRegistry } from "../component-registry"
import { SessionScheduler } from "../scheduler"
import { SessionSchema } from "../schema"
import { SessionStore } from "../store"
import { ContextBudget } from "./context-budget"
import { HarnessConfig } from "./harness-config"
import { SessionMaintenance } from "./maintenance"
import { SessionRunnerModel } from "./model"
import { createLLMEventPublisher } from "./publish-llm-event"
import { ProviderDispatch } from "./provider-dispatch"
import { ProviderRetry } from "./provider-retry"
import { SessionStrict } from "./strict"
import { ModelRouteProfileStore } from "./model-route-profile-store"
import { PromptEstimate } from "./prompt-estimate"
import { Token } from "../../util/token"

type Harness = Pick<HarnessConfig.Derived, "context" | "quality">

export interface Dependencies {
  readonly events: EventV2.Interface
  readonly llm: LLMClientShape
  readonly models: SessionRunnerModel.Interface
  readonly store: SessionStore.Interface
  readonly location: Location.Interface
  readonly snapshots: Snapshot.Interface
  readonly messengerStore: MessengerStore.Interface
  readonly offline: Offline.Interface
  readonly maintenance: SessionMaintenance.Interface
  readonly scheduler: SessionScheduler.Interface
  readonly db: Database.Interface["db"]
  readonly routeProfiles: ModelRouteProfileStore.Interface
  readonly components: SessionComponentRegistry.Interface
}

export const attemptSlot = (slot: SessionScheduler.AdmitInput, attempt: number): SessionScheduler.AdmitInput => ({
  ...slot,
  sessionID: `${slot.sessionID}#a${attempt}`,
  ephemeral: true,
})

export const folderExclusion = () => {
  let held: Deferred.Deferred<void> | undefined
  return {
    busy: () => held !== undefined,
    enter: (run: Effect.Effect<void>): Effect.Effect<Fiber.Fiber<void> | undefined> =>
      Effect.suspend((): Effect.Effect<Fiber.Fiber<void> | undefined> => {
        if (held !== undefined) return Effect.succeed(undefined)
        const token = Deferred.makeUnsafe<void>()
        held = token
        return Effect.forkDetach(
          run.pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (held === token) held = undefined
                Deferred.doneUnsafe(token, Effect.void)
              }),
            ),
          ),
        )
      }),
  }
}

export const make = (dependencies: Dependencies) => {
  const {
    events,
    llm,
    models,
    store,
    location,
    snapshots,
    messengerStore,
    offline,
    maintenance,
    scheduler,
    db,
    routeProfiles,
  } = dependencies
  const getSession = Effect.fn("StrictDrain.getSession")(function* (sessionID: SessionSchema.ID) {
    const session = yield* store.get(sessionID)
    if (!session) return yield* Effect.die(`Session not found: ${sessionID}`)
    return session
  })
  const getContext = Effect.fn("StrictDrain.getContext")(function* (sessionID: SessionSchema.ID) {
    return yield* store.context(sessionID)
  })

  const folder = folderExclusion()
  const sessionTail = new Map<SessionSchema.ID, Fiber.Fiber<void>>()
  return Effect.fn("SessionRunner.strictDrain")(function* (
    sessionID: SessionSchema.ID,
    harness: Harness,
    resolved: EffectiveConfig,
    first: SessionInput.Delivery | undefined,
    strict: OfficerHarness.StrictDetail,
  ) {
    const notice = (text: string, repair?: SessionMessage.SyntheticRepair) =>
      Effect.gen(function* () {
        yield* events.publish(SessionEvent.Synthetic, {
          sessionID,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          text,
          repair,
        })
      }).pipe(Effect.ignore)
    const session = yield* getSession(sessionID)
    const modelSession = { ...session, model: resolved.model as typeof session.model, device: resolved.device }
    const selected = yield* models
      .resolveWithDevice(modelSession)
      .pipe(
        Effect.catch((error: unknown) =>
          notice(
            error instanceof SessionRunnerModel.DevicePinError
              ? `⚠️ This turn couldn't run — ${error.message}.`
              : `⚠️ Strict mode couldn't run — the session's model is unavailable (${error instanceof Error ? error.message : String(error)}).`,
            error instanceof SessionRunnerModel.DevicePinError
              ? { type: "unpin-device", device: error.deviceID }
              : undefined,
          ).pipe(Effect.as(undefined)),
        ),
      )
    if (selected === undefined) return "handled" as const
    const model = selected.model
    const guardAttempt = <A, E, R>(attempt: Effect.Effect<A, E, R>): Effect.Effect<A, E | Error, R> =>
      selected.ran === undefined
        ? attempt
        : models.guardDispatch({ providerID: selected.ran.providerID, id: selected.ran.id }, attempt)
    const contextTokens = model.route.defaults.limits?.context
    const maxProviderAttempts = ProviderRetry.maxAttempts()
    const scheduledDevice = selected.device
    const routeProfile = yield* routeProfiles
      .resolve(
        {
          providerID: model.provider,
          wireModelID: model.id,
          serverKey: PromptEstimate.serverKey(model.route.endpoint?.baseURL, scheduledDevice.key),
          routeID: model.route.id,
          protocolID: model.route.protocol,
        },
        { safeDefault: { imagePatchPixels: Token.DEFAULT_IMAGE_PATCH_PIXELS } },
      )
      .pipe(
        Effect.orElseSucceed(() => ({
          promptFactor: 1,
          imagePatchPixels: Token.DEFAULT_IMAGE_PATCH_PIXELS,
          prefixCacheRetentionTokens: undefined,
        })),
      )
    const dispatchSlot = {
      sessionID: session.id as string,
      deviceKey: scheduledDevice.key,
      sessionClass: SessionScheduler.classForSessionType(resolved.type),
      ...(selected.substituted === undefined ? {} : { background: true }),
      ...(resolved.priority > 0 ? { priority: resolved.priority } : {}),
      ...(scheduledDevice.concurrency === undefined ? {} : { concurrency: scheduledDevice.concurrency }),
      ...(scheduledDevice.locality === undefined ? {} : { locality: scheduledDevice.locality }),
    }
    const slotFor = (attempt: number) => attemptSlot(dispatchSlot, attempt)
    const promptCacheKey = /^ses_[0-9a-f]{64}$/.test(session.id) ? session.id.slice(4) : session.id
    const thinkingBudget = resolved.reasoningBudget ?? model.route.defaults.limits?.thinkingBudget ?? 0
    const budgetEnforced = stanceOf("thinkingBudget", resolved.thinkingBudget)
    const completeOnce = (slot: SessionScheduler.AdmitInput, system: string, user: string, maxTokens: number) =>
      Effect.gen(function* () {
        const text: string[] = []
        const reasoning: string[] = []
        let costTokens: number | undefined
        const ordinaryRequest = LLM.request({
          model,
          system: [SystemPart.make(system)],
          messages: [Message.user(user)],
          tools: [],
          generation: { maxTokens },
        })
        const prepared = ProviderDispatch.prepare({
          request:
            resolved.reasoningBudget === 0 ? ProviderDispatch.withoutReasoning(ordinaryRequest) : ordinaryRequest,
          promptCacheKey,
          contextSize: model.route.defaults.limits?.context,
          prefixCacheRetentionTokens: routeProfile.prefixCacheRetentionTokens,
          imagePatchPixels: routeProfile.imagePatchPixels,
          profile: ContextBudget.enabled(harness.context, resolved.contextBudget)
            ? ContextBudget.resolve(harness.context, resolved.type)
            : undefined,
        })
        if (prepared.packed.dropped > 0)
          yield* Log.event("session.context.pack.evicted", {
            "session.id": session.id,
            "session.dropped": prepared.packed.dropped,
            "session.kept.tokens": prepared.packed.estimatedTokens,
            "session.context.size": prepared.packed.contextSize,
          })
        const result = yield* ProviderDispatch.open({
          events,
          scheduler,
          sessionID: session.id,
          slot,
          maxAttempts: maxProviderAttempts,
          hasOutput: () => text.length > 0 || reasoning.length > 0,
          costTokens: () => costTokens,
          plan: {
            kind: "generate",
            input: { llm, request: prepared.request, enabled: budgetEnforced, budget: thinkingBudget },
          },
          consume: (stream) =>
            guardAttempt(
              stream.pipe(
                Stream.runForEach((event) => {
                  if (LLMEvent.is.textDelta(event)) text.push(event.text)
                  else if (event.type === "reasoning-delta") reasoning.push(event.text)
                  else if (event.type === "step-finish" && event.usage !== undefined)
                    costTokens =
                      (event.usage.nonCachedInputTokens ?? event.usage.inputTokens ?? 0) +
                      (event.usage.outputTokens ?? 0)
                  return Effect.void
                }),
              ),
            ),
        })
        if (result._tag === "Failure") return yield* Effect.failCause(result.cause)
        return text.join("").trim() || reasoning.join("")
      }).pipe(Effect.mapError((error) => ({ message: error instanceof Error ? error.message : String(error) })))
    let promotion = first
    for (;;) {
      if (promotion === undefined) return "handled" as const
      const cutoff = yield* EventV2.latestSequence(db, sessionID)
      let promoted = 0
      if (promotion === "steer") promoted = yield* SessionInput.promoteSteers(db, events, sessionID, cutoff)
      if (promotion === "queue") {
        promoted += Number(yield* SessionInput.promoteNextQueued(db, events, sessionID))
        promoted += yield* SessionInput.promoteSteers(db, events, sessionID, cutoff)
      }
      if (promoted === 0) return "handled" as const
      const context = yield* getContext(sessionID)
      const task = SessionStrict.lastUserText(context)
      if (task === undefined) return "handled" as const
      const taskKey =
        context.findLast((message) => message.type === "user" && message.text.trim() === task)?.id ?? `seq${cutoff}`
      {
        const tail = sessionTail.get(sessionID)
        if (tail !== undefined) {
          yield* Fiber.await(tail)
          sessionTail.delete(sessionID)
        }
      }
      yield* JhStore.purgeExpired(db, { now: Date.now() }).pipe(
        Effect.catchDefect((defect) =>
          Log.event("session.strict.retention.failed", {
            "session.id": sessionID,
            "session.defect": Log.fault(defect),
          }).pipe(Effect.as(0)),
        ),
      )
      let resumeReadFailed = false
      const saved = yield* JhStore.latest(db, `jh_${sessionID}_`).pipe(
        Effect.catchDefect((defect) =>
          Effect.sync(() => {
            resumeReadFailed = true
          }).pipe(
            Effect.andThen(
              Log.event("session.strict.resume.failed", {
                "session.id": sessionID,
                "session.defect": Log.fault(defect),
              }),
            ),
            Effect.as(undefined),
          ),
        ),
      )
      const resumable = saved !== undefined && saved.status !== "done"
      const wantsResume = SessionStrict.resumeIntent(task)
      if (wantsResume && resumeReadFailed) {
        yield* notice(
          "Strict could not safely read the saved controller state. Your working files remain available. Describe a new task to continue from those files.",
        )
        return "handled" as const
      }
      const resuming = wantsResume && resumable
      const goal = resuming ? saved!.goal : task
      const resumeState = resuming ? saved!.state : undefined
      const savedKey = resuming ? saved!.id : `jh_${sessionID}_${taskKey}`
      if (!resuming) {
        const verdict = wantsResume
          ? ("chat" as const)
          : SessionStrict.routeOf(
              yield* completeOnce(dispatchSlot, SessionStrict.ROUTE_SYSTEM, task, SessionStrict.ROUTE_TOKENS).pipe(
                Effect.catch(() => Effect.succeed("TASK")),
              ),
            )
        if (saved !== undefined && saved.status === "running") {
          const shortGoal = saved.goal.length > 100 ? saved.goal.slice(0, 100) + "…" : saved.goal
          yield* notice(
            `⏸️ A previous Strict run was interrupted before finishing — “${shortGoal}”. Your files kept every verified step; say "resume" to continue it.`,
          )
          yield* JhStore.save(db, {
            id: saved.id,
            goal: saved.goal,
            status: "interrupted",
            state: saved.state,
            now: Date.now(),
          })
        }
        if (verdict === "chat") return "chat" as const
      }
      const rootType = yield* rootSessionType(sessionID, (id) => store.get(id as SessionSchema.ID))
      const hostileInput = yield* HostExec.chainHasHostileBinding(sessionID, {
        bindingsForSession: (id) => messengerStore.bindingsForSession(id),
        parentOf: (id) => store.get(id as SessionSchema.ID).pipe(Effect.map((info) => info?.parentID)),
      })
      const backend = HostExec.probe()
      const strictHost: HostExec.SessionHost = {
        rootType,
        hostileInput,
        safeMode: stanceOf("safeMode", resolved.safeMode),
        egress: offline.egressEnv(),
        backend,
      }
      if (HostExec.decide({ rootType, hostileInput, backend, safeMode: resolved.safeMode }) === "deny") {
        yield* notice(
          `🛡️ Strict mode can't run this here. ${HostExec.denyMessage(rootType, hostileInput, resolved.safeMode)} Answering normally instead.`,
        )
        return "chat" as const
      }
      const folderBusyNotice =
        "🛡️ Strict mode can't run this here yet — another Strict run is already working in this folder, " +
        "and two engines must never edit the same working tree. Answering normally instead; ask again once it finishes."
      if (folder.busy()) {
        yield* notice(folderBusyNotice)
        return "chat" as const
      }
      let attempts =
        resumeState !== undefined
          ? 1
          : Math.max(1, Math.min(SessionStrict.MAX_ATTEMPTS, Math.floor(strict.attempts ?? 1)))
      let baseline: ReadonlyMap<string, string> | undefined
      let forks: string[] = []
      const removeForks = (dirs: readonly string[]) =>
        Effect.all(
          dirs.map((dir) =>
            Effect.promise(() => fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined)),
          ),
          { concurrency: "unbounded", discard: true },
        )
      if (attempts > 1) {
        baseline = yield* Effect.promise(() => SessionStrict.manifestFor(location.directory))
        for (let i = 0; i < attempts; i++) {
          const fork = yield* Effect.promise(() => SessionStrict.forkWorkspace(location.directory, i + 1))
          if ("refused" in fork) {
            yield* notice(`🛡️ Racing is OFF for this task — ${fork.refused}. Running a single attempt instead.`)
            yield* removeForks(forks)
            forks = []
            attempts = 1
            break
          }
          forks.push(fork.dir)
        }
      }
      const single = attempts === 1
      yield* notice(
        resuming
          ? `▶️ Resuming the Strict run — picking up from the last verified step.`
          : single
            ? `🛡️ Strict mode: working on this step-by-step — plan, verified actions, and recovery notices will appear below.`
            : `🛡️ Strict mode: racing ${attempts} independent attempts on isolated copies of the folder — the first verified success is kept, the rest are discarded.`,
      )
      let stopRequested = false
      const abortWatch: Effect.Effect<never, JhEngine.LLMFail> = Effect.gen(function* () {
        for (;;) {
          if (stopRequested) return yield* Effect.fail({ message: "stopped by the user" })
          yield* Effect.sleep(Duration.millis(500))
        }
      })
      const completeAbortable = (i: number) => (system: string, user: string, maxTokens: number) =>
        Effect.raceFirst(completeOnce(single ? dispatchSlot : slotFor(i + 1), system, user, maxTokens), abortWatch)
      let winnerIdx: number | undefined
      const startSnapshot = yield* snapshots.capture()
      const runPublisher = createLLMEventPublisher(events, {
        sessionID,
        agent: String(resolved.agent ?? session.agent ?? "nova"),
        model: {
          id: ModelV2.ID.make(model.id),
          providerID: ProviderV2.ID.make(model.provider),
          ...(session.model?.variant === undefined ? {} : { variant: session.model.variant }),
        },
        ...(startSnapshot === undefined ? {} : { snapshot: startSnapshot }),
        executionBoundary: SessionExecutionAttempt.advanceCurrent,
        providerToolProtocol: SessionExecutionAttempt.providerToolProtocolCurrent,
        toolDispatched: SessionExecutionAttempt.toolDispatchedCurrent,
        toolSettled: SessionExecutionAttempt.toolSettledCurrent,
      })
      const racerActions: SessionStrict.MaterializedAction[][] = single ? [] : forks.map(() => [])
      const recordAction = (i: number) => (action: SessionStrict.MaterializedAction) =>
        Effect.sync(() => {
          const buf = racerActions[i]!
          buf.push(action)
          if (buf.length > SessionStrict.MATERIALIZED_ACTION_CAP) buf.shift()
        })
      const yieldToQueuedUser = Effect.gen(function* () {
        if (yield* SessionInput.hasPending(db, sessionID, "queue")) stopRequested = true
      })
      const actionBoundary = (action: Effect.Effect<void>) => action.pipe(Effect.andThen(yieldToQueuedUser))
      const singleActions: SessionStrict.MaterializedAction[] = []
      let actionSeq = 0
      const publishAction = (action: SessionStrict.MaterializedAction) =>
        Effect.gen(function* () {
          if (single) singleActions.push(action)
          const id = `jh_a${++actionSeq}`
          yield* runPublisher.publish({ type: "tool-input-start", id, name: action.tool })
          yield* runPublisher.publish({ type: "tool-call", id, name: action.tool, input: action.args })
          yield* runPublisher.publish({
            type: "tool-result",
            id,
            name: action.tool,
            result: action.ok ? { type: "text", value: action.output } : { type: "error", value: action.output },
          })
        }).pipe(
          Effect.catchCause((cause) =>
            Log.event("session.strict.action.failed", {
              "session.id": sessionID,
              "session.cause": Log.fault(cause),
            }),
          ),
        )
      const runOne = (i: number, cwd: string) =>
        SessionStrict.runTask({
          task: goal,
          cwd,
          strict,
          quality: { ...harness.quality, enabled: resolved.quality ?? harness.quality.enabled },
          ...(contextTokens === undefined ? {} : { contextTokens }),
          host: strictHost,
          completeOnce: completeAbortable(i),
          ...(resumeState === undefined ? {} : { resume: resumeState }),
          onMilestone: (text) => notice(single ? text : `[attempt ${i + 1}/${attempts}] ${text}`),
          aborted: () => stopRequested || (winnerIdx !== undefined && winnerIdx !== i),
          onAction: single
            ? (action) => actionBoundary(publishAction(action))
            : (action) => actionBoundary(recordAction(i)(action)),
          checkpoint: single
            ? (state) => {
                const now = Date.now()
                return Effect.gen(function* () {
                  yield* JhStore.save(db, { id: savedKey, goal, status: "running", state, now })
                  yield* SessionPlan.projectJh(dependencies.components, { sessionID, goal, state, now })
                }).pipe(Effect.ignore)
              }
            : undefined, // racers don't persist; the winner's final state is saved below
        }).pipe(
          Effect.tap((r) =>
            Effect.sync(() => {
              if (r.status === "done" && winnerIdx === undefined) winnerIdx = i
            }),
          ),
          Effect.catchCause((cause: Cause.Cause<unknown>) =>
            Log.event("session.strict.attempt.failed", {
              "session.id": sessionID,
              attempt: i + 1,
              "session.cause": Log.fault(cause),
            }).pipe(Effect.as(undefined)),
          ),
        )
      let endBoundary:
        | { readonly snapshot: Snapshot.ID | undefined; readonly files: readonly RelativePath[] | undefined }
        | undefined
      const captureEndBoundary = Effect.fnUntraced(function* () {
        if (endBoundary !== undefined) return endBoundary
        const endSnapshot = yield* snapshots.capture()
        const files =
          startSnapshot && endSnapshot
            ? yield* snapshots
                .files({ from: startSnapshot, to: endSnapshot })
                .pipe(Effect.catch(() => Effect.succeed(undefined)))
            : undefined
        endBoundary = { snapshot: endSnapshot, files }
        return endBoundary
      })
      let runSettled = false
      const settleRunMessage = Effect.gen(function* () {
        if (runSettled) return
        if (actionSeq === 0) return
        if (runPublisher.stepSettlement() !== undefined) return
        runSettled = true
        const boundary = yield* captureEndBoundary()
        yield* events.publish(SessionEvent.Step.Ended, {
          sessionID,
          timestamp: yield* DateTime.now,
          assistantMessageID: yield* runPublisher.startAssistant(),
          finish: "stop",
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          snapshot: boundary.snapshot,
          files: boundary.files,
        })
      }).pipe(Effect.ignore)
      const publishSummary = (report: JhEngine.Report, appliedFiles: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const milestones = report.state.log
            .map((entry) => SessionStrict.milestone(entry))
            .filter((line): line is string => line !== undefined)
          const prompts = SessionStrict.summaryPrompt({
            goal,
            status: report.status,
            ...(report.reason === undefined ? {} : { reason: report.reason }),
            milestones,
            appliedFiles,
            keptBest: report.keptBest,
          })
          const publisher = runPublisher
          const prepared = ProviderDispatch.prepare({
            request: LLM.request({
              model,
              system: [SystemPart.make(prompts.system)],
              messages: [Message.user(prompts.user)],
              tools: [],
              generation: { maxTokens: SessionStrict.SUMMARY_TOKENS },
            }),
            promptCacheKey,
            contextSize: model.route.defaults.limits?.context,
            prefixCacheRetentionTokens: routeProfile.prefixCacheRetentionTokens,
            imagePatchPixels: routeProfile.imagePatchPixels,
            profile: ContextBudget.enabled(harness.context, resolved.contextBudget)
              ? ContextBudget.resolve(harness.context, resolved.type)
              : undefined,
          })
          let summaryOutput = false
          const dispatched = yield* ProviderDispatch.open({
            events,
            scheduler,
            sessionID: session.id,
            slot: dispatchSlot,
            maxAttempts: maxProviderAttempts,
            hasOutput: () => summaryOutput,
            costTokens: () => {
              if (publisher.hasProviderError()) return undefined
              const settlement = publisher.stepSettlement()
              return settlement === undefined ? undefined : settlement.tokens.input + settlement.tokens.output
            },
            plan: {
              kind: "generate",
              input: { llm, request: prepared.request, enabled: budgetEnforced, budget: thinkingBudget },
            },
            consume: (stream) =>
              guardAttempt(
                stream.pipe(
                  Stream.runForEach((event) => {
                    if (LLMEvent.is.textDelta(event) || LLMEvent.is.reasoningDelta(event)) summaryOutput = true
                    return publisher.publish(event)
                  }),
                ),
              ),
          })
          if (dispatched._tag === "Failure") yield* Effect.failCause(dispatched.cause)
          const settlement = publisher.stepSettlement()
          if (settlement !== undefined && !publisher.hasProviderError()) {
            runSettled = true
            const boundary = yield* captureEndBoundary()
            yield* events.publish(SessionEvent.Step.Ended, {
              sessionID,
              timestamp: yield* DateTime.now,
              assistantMessageID: yield* publisher.startAssistant(),
              finish: settlement.finish,
              cost: 0,
              tokens: settlement.tokens,
              snapshot: boundary.snapshot,
              files: boundary.files,
            })
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Log.event("session.strict.summary.failed", {
              "session.id": sessionID,
              "session.cause": Log.fault(cause),
            }),
          ),
          Effect.andThen(settleRunMessage),
        )
      const finalize = Effect.gen(function* () {
        const reports = single
          ? [yield* runOne(0, location.directory)]
          : yield* Effect.all(
              forks.map((dir, i) => runOne(i, dir)),
              { concurrency: "unbounded" },
            )
        const report =
          winnerIdx !== undefined ? reports[winnerIdx] : (reports.find((r) => r !== undefined) ?? undefined)
        if (report === undefined) {
          yield* notice(
            !single
              ? "⚠️ The Strict run hit an internal error — see the server log. YOUR FOLDER IS UNCHANGED — the attempts ran on isolated copies of it."
              : actionSeq > 0
                ? `⚠️ The Strict run hit an internal error — see the server log. It had already written to your working directory (${actionSeq} action${actionSeq === 1 ? "" : "s"} above) and those changes are still there; use Revert on this message to undo them.`
                : "⚠️ The Strict run hit an internal error — see the server log. It had not written anything yet, so your folder is unchanged.",
          )
          yield* removeForks(forks)
          return
        }
        let appliedFiles: string[] = single ? [...SessionStrict.filesWritten(singleActions)] : []
        if (!single) {
          const winner = winnerIdx
          if (winner !== undefined && baseline) {
            appliedFiles = yield* Effect.promise(() =>
              SessionStrict.applyBack(forks[winner]!, location.directory, baseline),
            )
            yield* notice(
              `🏁 Attempt ${winner + 1}/${attempts} WON the race — ${appliedFiles.length} changed file${appliedFiles.length === 1 ? "" : "s"} applied to the folder: ${appliedFiles.slice(0, 8).join(", ")}${appliedFiles.length > 8 ? ", …" : ""}`,
            )
            yield* removeForks(forks)
          } else if (stopRequested) {
            yield* notice(`🏁 The race was stopped before any attempt verified success — YOUR FOLDER IS UNCHANGED.`)
            yield* removeForks(forks)
          } else {
            yield* notice(
              `🏁 No attempt verified success — YOUR FOLDER IS UNCHANGED. The attempt workspaces are kept for inspection: ${forks.join(" · ")}`,
            )
          }
        }
        yield* JhStore.save(db, {
          id: savedKey,
          goal,
          status: report.status,
          state: report.state,
          now: Date.now(),
        }).pipe(Effect.ignore)
        yield* SessionPlan.projectJh(dependencies.components, {
          sessionID,
          goal,
          state: report.state,
          now: Date.now(),
        })
        yield* notice(
          SessionStrict.terminalNotice({
            status: report.status,
            ...(report.reason === undefined ? {} : { reason: report.reason }),
            steps: report.state.tree.nodes.size,
            single,
            keptBest: report.keptBest,
            ...(report.baselineRed === undefined ? {} : { baselineRed: report.baselineRed }),
          }),
        )
        if (!single && winnerIdx !== undefined)
          for (const action of racerActions[winnerIdx]!) yield* publishAction(action)
        yield* publishSummary(report, appliedFiles)
      }).pipe(
        Effect.catchCause((cause) =>
          Log.event("session.strict.finalize.failed", {
            "session.id": sessionID,
            "session.cause": Log.fault(cause),
          }),
        ),
        Effect.andThen(settleRunMessage),
        Effect.andThen(maintenance.postRun(sessionID).pipe(Effect.ignore)),
      )
      const worker = yield* folder.enter(
        finalize.pipe(Effect.ensuring(Effect.sync(() => sessionTail.delete(sessionID)))),
      )
      if (worker === undefined) {
        yield* removeForks(forks)
        yield* notice(folderBusyNotice)
        return "chat" as const
      }
      sessionTail.set(sessionID, worker)
      yield* Fiber.join(worker).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            stopRequested = true
          }),
        ),
      )
      sessionTail.delete(sessionID)
      promotion = "queue"
      if (!(yield* SessionInput.hasPending(db, sessionID, "queue"))) return "handled" as const
    }
  })
}
