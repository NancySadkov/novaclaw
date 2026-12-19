export * as SessionRunnerLLM from "./llm"

import { FeltTime } from "./felt-time"
import { resolveSessionMode } from "../mode"
import { WorkProjects } from "../../work-project/store"
import {
  LLM,
  LLMClient,
  LLMError,
  LLMEvent,
  Message,
  SystemPart,
  InvalidRequestReason,
  isContextOverflowFailure,
  mediaLimitFailure,
  promptTokensFrom,
  contextLimitFrom,
  type FinishReason,
  type LLMRequest,
  type Model,
  type ProviderErrorEvent,
  type ToolResultValue,
  isModelMissing,
} from "@novaclaw/llm"
import {
  Cause,
  Clock,
  DateTime,
  Duration,
  Effect,
  Exit,
  FiberSet,
  Layer,
  Option,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import path from "path"
import { Operator } from "../../operator"
import { Template } from "../../template"
import * as HarnessVoice from "../harness-voice"
import * as TemplateRequest from "../../template/request"
import { AgentV2 } from "../../agent"
import { AgentModelFit } from "../../agent/model-fit"
import { CutReply } from "./cut-reply"
import { MuteSpeech } from "./mute-speech"
import { ModelHealth } from "./model-health"
import { ProviderRecovery } from "./provider-recovery"
import { Config } from "../../config"
import { ConfigToolRouting } from "../../config/tool-routing"
import { Coordination } from "../../coordination"
import { Global } from "../../global"
import { ascending } from "@novaclaw/schema/identifier"
import { Database } from "../../database/database"
import { EventV2 } from "../../event"
import { Location } from "../../location"
import { ProviderCapability } from "../../provider-capability"
import { ModelV2 } from "../../model"
import { ModelPrefixCache } from "../../model-prefix-cache"
import { ProviderV2 } from "../../provider"
import { SystemContext } from "../../system-context/index"
import { SystemContextRegistry } from "../../system-context/registry"
import { ToolCatalogueGuidance } from "../../tool-catalogue-guidance"
import { OwnedRuntimeContext } from "../owned-runtime-context"
import { ToolDiscovery } from "../../tool-discovery"
import { OfficerPrompt } from "../../officer-prompt"
import { ReferenceGuidance } from "../../reference/guidance"
import { ToolRegistry } from "../../tool/registry"
import { ToolOutputStore } from "../../tool-output-store"
import { ContextManager } from "../context-manager"
import { SessionCompaction } from "../compaction"
import { ContextEditor } from "./context-editor"
import { PromptDelta } from "./prompt-delta"
import { Durable } from "../durable"
import { SessionCompactionRequest } from "../compaction-request"
import { SessionEvent } from "../event"
import { SessionHistory } from "../history"
import { SessionInput } from "../input"
import { Prompt } from "../prompt"
import { SessionNotice } from "../notice"
import { Steering } from "../steering"
import { SessionMessage } from "../message"
import { SessionPatch } from "../patch"
import { SessionSchema } from "../schema"
import { OldContext } from "../old-context"
import { PromptCapture } from "../prompt-capture"
import { SessionStore } from "../store"
import { SessionTodo } from "../todo"
import { SessionComponentRegistry } from "../component-registry"
import { Log } from "@novaclaw/schema/log"
import { SessionStatusEvent } from "@novaclaw/schema/session-status-event"

import { EFFECTIVE_CONFIG_DEFAULTS, rootSessionType, stanceOf } from "../config-resolve"
import { OfficerHarness } from "../officer-harness"
import { SessionEffectiveConfig } from "../effective-config"
import { AgentJail } from "../../agent-jail"
import { MessengerStore } from "../../messenger/store"
import { MessengerGatewayHandle } from "../../messenger/gateway-handle"
import { MessengerSensing } from "../../messenger/sensing"
import { OperatorBlock } from "../../visceral/operator-block"
import { Offline } from "../../offline"
import { PluginV2 } from "../../plugin"
import { SessionScheduler } from "../scheduler"
import { DeviceRegistry } from "../device-registry"
import { type RunError, Service } from "./index"
import { SessionRunnerModel } from "./model"
import { Endpoint } from "./endpoint"
import { ProviderSession } from "./provider-session"
import { RepetitionFloor } from "./repetition-floor"
import { SessionMaintenance } from "./maintenance"
import { ScratchHorizon } from "../../scratch/horizon"
import { Scratch } from "../../scratch"
import { PromptManager } from "./prompt-manager"
import { HarnessConfig } from "./harness-config"
import { StrictDrain } from "./strict-drain"
import { createLLMEventPublisher, interruptedToolMessage } from "./publish-llm-event"
import { SessionExecutionAttempt } from "../execution-attempt"
import {
  attachmentModality,
  feltMessages,
  freshImageCount,
  toLLMMessages,
  type Sensed as ToLLMSensed,
  unreadableTurnAttachments,
  effectiveCapabilities,
} from "./to-llm-message"
import { AdhocGuidance } from "../../adhoc-tools/guidance"
import { SessionDrive } from "./drive"
import { SessionCompletion } from "../completion"
import { ExitTool } from "../../tool/exit"
import { FinishRecovery } from "./finish-recovery"
import { UtilityCap } from "./utility-cap"
import { ShortAnswer } from "./short-answer"
import { StallTaxonomy } from "../../observability/stall-taxonomy"
import { FinishAudit } from "./finish-audit"
import { BoundedClaim } from "./bounded-claim"
import { PostfixPrompt } from "./postfix-prompt"
import { PromptEstimate } from "./prompt-estimate"
import { ModelRouteProfileStore } from "./model-route-profile-store"
import { OverflowRecoveryPolicy } from "./overflow-recovery-policy"
import { Token } from "../../util/token"
import { RequestFootprint } from "./footprint"
import { ContextBudget } from "./context-budget"
import { ShortChat } from "./short-chat"
import {
  detectDoomLoop,
  detectFailureStreak,
  toolCallsSinceLastUser,
  unansweredReply,
  isEmptyAssistantTurn,
  lastAssistantText,
  DOOM_LOOP_THRESHOLD,
} from "./doom-loop"
import { TextualCall } from "./textual-call"
import { MAX_STEPS_PROMPT } from "./max-steps"
import { ProviderRetry } from "./provider-retry"
import { ProviderDispatch } from "./provider-dispatch"
import { ReasoningBudget } from "./reasoning-budget"
import { TurnTiming } from "./turn-timing"
import { ProviderStreamLiveness } from "./provider-stream-liveness"
import { Quality } from "./quality"
import { SessionQualityCheck } from "../quality-check"
import { QualityProvision } from "./quality-provision"
import { Snapshot } from "../../snapshot"
import { AppProcess } from "../../process"
import { ChildProcess } from "effect/unstable/process"
import { makeLocationNode } from "../../effect/app-node"
import { llmClient } from "../../effect/app-node-platform"
import { AttachmentPaths } from "./attachment-paths"
import { CalloutPolicy } from "../../callout-policy"
import { ProjectGrounding } from "./project-grounding"
import { UnfinishedSet } from "./unfinished-set"
import { UnfinishedShells } from "./unfinished-shells"
import { BashJobs } from "../../tool/bash-jobs"
import { SessionMapRetention } from "./session-map-retention"
import { SessionDriveState } from "./drive-state"
import { applySteerProvenance, lastRealUserIndex, lastRealUserText, stripAutomatedEcho } from "../steer-provenance"
import { VisionCopy } from "./vision-copy"
import { ToolOutputSummary } from "./tool-output-summary"
import { Emotion } from "../../emotion"
import { Sentence } from "../../sentence"
import { Reaction } from "../../reaction"
import { isSteerText } from "../steer-provenance"
import { CloseThinking } from "./close-thinking"
import { ContinuationProbe } from "./continuation-probe"
import { NamedSpeakers } from "./named-speakers"
import { VoiceHold } from "../voice-hold"
import { Visceral } from "../../visceral"
import { VisceralScan } from "../../visceral/scan"
import { VisceralSoundFile } from "../../visceral/sound-file"
import { VisceralTools } from "../../visceral/tools"
import { VisceralCommands } from "../../visceral/commands"
import { Directory } from "../../util/directory"
import { Touch } from "../../visceral/touch"
import { TouchKinds } from "../../visceral/touch-kinds"
import { AffectAppraisal } from "../../affect/appraisal"
import { AffectFace } from "../../affect/face"
import { AffectEngine } from "../../affect/engine"
import { AffectStore } from "../../affect/store"
import { SettingsConfigStore } from "../../settings-config-store"
import { AffectIntrospect } from "../../affect/introspect"
import { NovaGarb } from "../../novagarb/service"
import { Senses } from "../../visceral/senses"
import { Restraint } from "../../visceral/restraint"
import { AffectRun } from "../../affect/run"
import { Perplexity } from "../../perplexity/perplexity"
import { GeneStatistics } from "../../gene-statistics/gene-statistics"
import { TokenTrace } from "../../token-trace/token-trace"
import { Diary } from "../../diary"
import { Reminder } from "../../reminder"
import { InstanceClock } from "../../instance-clock"
import { VisceralJavaScript } from "../../visceral/javascript"
import { SessionVisceral } from "@novaclaw/schema/session-visceral"
import { Nudge } from "../../nudge"
import { NudgeService } from "../../nudge-service"
import { AgentConfigStore } from "../../agent-config-store"
import { ResourcePressureContext } from "../../resource-pressure-context"
import { Shell } from "../../shell"

const PROMPT_CONTEXT_KEY = SystemContext.Key.make("core/prompt")
const PROMPT_CONTEXT_VALUE = Schema.Struct({
  text: Schema.String,
  grounding: Schema.Struct({
    directory: Schema.optional(Schema.String),
    scratch: Schema.optional(Schema.String),
    projectFiles: Schema.optional(Schema.Array(Schema.String)),
    workLog: Schema.optional(Schema.String),
  }),
})
const PROMPT_CONTEXT_CODEC = Schema.toCodecJson(PROMPT_CONTEXT_VALUE)


const STEER_POLL_MS = 400
const SLOW_STAGE_MS = 10_000

const WAITING_FOR_INPUT = "Waiting for input…"
const FELT_POLL_MS = 1_000


const QUEUE_RECHECK_MS = 5_000

const schedulerSliceMs = (config: { readonly schedulerSliceMinutes?: number }): number | undefined =>
  config.schedulerSliceMinutes === undefined || config.schedulerSliceMinutes <= 0
    ? undefined
    : config.schedulerSliceMinutes * 60_000

const turnSeat = (
  sessionID: string,
  device: SessionScheduler.SeatDevice,
  config: { readonly type?: string; readonly priority?: number; readonly schedulerSliceMinutes?: number } | undefined,
  substituted?: unknown,
): SessionScheduler.AdmitInput =>
  SessionScheduler.seat(sessionID, device, {
    type: config?.type,
    priority: config?.priority,
    sliceMs: config === undefined ? undefined : schedulerSliceMs(config),
    background: substituted !== undefined,
  })

const aliveButSlow = (failure: LLMError | undefined): boolean =>
  failure?.reason._tag === "Transport" && failure.reason.kind === "Timeout"

const providerFailureDetail = (message: string | undefined, failure: LLMError | undefined): string | undefined => {
  const status = failure === undefined ? undefined : ProviderRetry.statusCode(failure)
  const head = [failure?.reason._tag, status === undefined ? undefined : `HTTP ${status}`]
    .filter((part): part is string => part !== undefined && part !== "")
    .join(" ")
  const body = (message ?? failure?.reason.message ?? "").replace(/\s+/g, " ").trim()
  if (body === "") return head === "" ? undefined : head
  return head === "" ? body : `${head}: ${body}`
}



export const interruptedThought = (owner: string): string => `\n\nWait! I must consider a new message from ${owner}.`

export const shouldCheckForSteer = (input: {
  readonly sawToolCall: boolean
  readonly alreadyCut: boolean
  readonly now: number
  readonly lastCheck: number
}): boolean => !input.sawToolCall && !input.alreadyCut && input.now - input.lastCheck >= STEER_POLL_MS

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2.Service
    const llm = yield* LLMClient.Service
    const agents = yield* AgentV2.Service
    const novaGarb = yield* NovaGarb.Service
    const settingsStore = yield* SettingsConfigStore.Service
    const introspect = (sessionID: string, text: string, failed: { reported: boolean }) =>
      AffectAppraisal.feel(db, novaGarb, settingsStore, {
        sessionID,
        text,
        source: AffectIntrospect.SOURCE,
        perspective: "written",
        failed,
      })
    const tools = yield* ToolRegistry.Service
    const models = yield* SessionRunnerModel.Service
    const routeProfiles = yield* ModelRouteProfileStore.Service
    const store = yield* SessionStore.Service
    const driveState = yield* SessionDriveState.Service
    const effective = yield* SessionEffectiveConfig.Service
    const location = yield* Location.Service
    const systemContext = yield* SystemContextRegistry.Service
    const config = yield* Config.Service
    const snapshots = yield* Snapshot.Service
    const messengerStore = yield* MessengerStore.Service
    const offline = yield* Offline.Service
    const scheduler = yield* SessionScheduler.Service
    const compactionRequests = yield* SessionCompactionRequest.Service
    const maintenance = yield* SessionMaintenance.Service
    const components = yield* SessionComponentRegistry.Service
    const nudges = yield* NudgeService.Service
    const resourcePressure = yield* ResourcePressureContext.Service
    const db = (yield* Database.Service).db
    const agentConfigs = yield* AgentConfigStore.Service
    const officerPaused = (sessionID: SessionSchema.ID) =>
      Effect.gen(function* () {
        const officer = yield* WorkProjects.owner(db, sessionID)
        return officer !== undefined && (yield* AgentConfigStore.paused(agentConfigs)).has(officer)
      })
    const heldOrPaused = (sessionID: SessionSchema.ID) =>
      Effect.gen(function* () {
        return (yield* WorkProjects.held(db, sessionID)) || (yield* officerPaused(sessionID))
      })
    const nudgeStops = new Set<SessionSchema.ID>()
    const claimNudges = (sessionID: SessionSchema.ID, officer: string, event: Nudge.Event, body?: string) =>
      Effect.gen(function* () {
        return yield* BoundedClaim.bounded(
          nudges.claim({
            sessionID,
            agentID: officer,
            directory: location.directory,
            event,
            roster: yield* agents.all(),
            judge: (input) => judgeNudge(sessionID, input.hook),
            ...(body === undefined ? {} : { body }),
          }),
          { sessionID, event: event.type },
        )
      })
    const noticeNudges = Effect.fn("SessionRunner.noticeNudges")(function* (
      sessionID: SessionSchema.ID,
      agentID: string | undefined,
      event: Nudge.Event,
    ) {
      const claimed = yield* claimNudges(sessionID, String(agentID ?? AgentV2.DEFAULT_COLLEAGUE_ID), event)
      for (const nudge of claimed)
        yield* events
          .publish(SessionEvent.Synthetic, {
            sessionID,
            messageID: SessionMessage.ID.create(),
            timestamp: yield* DateTime.now,
            text: `⚠️ ${nudge.text.trim()}`,
          })
          .pipe(Effect.ignore)
      return claimed.length
    })
    const deliverNudges: (
      sessionID: SessionSchema.ID,
      agentID: string | undefined,
      event: Nudge.Event,
      enabled?: boolean,
      body?: string,
    ) => Effect.Effect<number> = Effect.fn("SessionRunner.deliverNudges")(function* (
      sessionID: SessionSchema.ID,
      agentID: string | undefined,
      event: Nudge.Event,
      enabled = true,
      body?: string,
    ) {
      if (!enabled) return 0
      if (Restraint.PUSHES_TO_ACT.has(event.type) && (yield* Restraint.of(db, sessionID)).held) return 0
      if ((yield* resolveSessionMode(db, sessionID)) !== "agent") return 0
      const officer = String(agentID ?? AgentV2.DEFAULT_COLLEAGUE_ID)
      const claimed = yield* claimNudges(sessionID, officer, event, body)
      for (const nudge of claimed) {
        const cleared = nudge.clearChat === true
        if (cleared) yield* SessionHistory.clearMessages(db, sessionID)
        const breakLoop = nudge.compactingBreak === true
        const compact = breakLoop || nudge.forceCompaction === true
        if (compact) {
          const harness = yield* harnessConfig(officer as AgentV2.ID)
          yield* runManualCompaction(sessionID, harness.compaction, { breakLoop }).pipe(
            Effect.catchCause(() => Effect.void),
          )
        }
        const sleepSeconds = nudge.sleepSeconds ?? 0
        if (sleepSeconds > 0) yield* Effect.sleep(Duration.seconds(sleepSeconds))
        const stop = nudge.stopOfficer === true
        if (stop) nudgeStops.add(sessionID)
        if (cleared || compact || sleepSeconds > 0 || stop)
          yield* Log.event("session.nudge.actions", {
            "session.id": sessionID,
            "nudge.id": nudge.id,
            "nudge.clear": cleared,
            "nudge.compact": compact,
            "nudge.compact.break": breakLoop,
            "nudge.stop": stop,
            "nudge.sleep.seconds": sleepSeconds,
          })
        yield* Senses.feel(db, sessionID, { source: `${Senses.NUDGE_PREFIX}${nudge.id}`, text: Nudge.prompt(nudge, event) })
      }
      return claimed.length
    })
    let driveRounds = 0
    const PERPLEXITY_SELF_ASSESS_TOKENS = 64
    const contextMismatchNotice = (modelName: string, believed: number, served: number) =>
      `⚠️ This colleague is stopped: the model ${modelName} now accepts only ${served.toLocaleString("en-US")} tokens of context, ` +
      `but NovaClaw has it set to ${believed.toLocaleString("en-US")}. The model server was most likely restarted with a different ` +
      `context size. Compacting to the wrong size would fail again and again, so nothing was cut. Set the model's context size ` +
      `to match the server (or restart the server with the size it is set to), then send a message here to resume.`
    const CUT_REPLY_TAIL = 160
    const interruptedReplyMessage = (tail: string) =>
      "Your last reply was interrupted while you were writing it, so it stops in the middle. It currently ends with:\n" +
      `"…${tail.trimStart()}"\n` +
      "Answer what interrupted you if it needs an answer, then carry on that reply from exactly where it stops. " +
      "Do not start it over and do not repeat what is already written."
    const carryOnInstead = (sessionID: SessionSchema.ID, agentID: string | undefined, carryOn: SessionDrive.CarryOn) =>
      Effect.gen(function* () {
        yield* awaitVoice(sessionID, agentID)
        if (carryOn.kind === "silent") return false
        yield* Steering.inject(db, events, { sessionID, reason: "standing-reply", text: carryOn.text })
        return true
      })
    const feltPending = (sessionID: SessionSchema.ID) =>
      Effect.gen(function* () {
        if (!(yield* Senses.wakes(db, sessionID))) return false
        if ((yield* resolveSessionMode(db, sessionID)) === "agent") return true
        yield* Senses.forget(db, sessionID)
        return false
      })
    const feltWithin = (sessionID: SessionSchema.ID, milliseconds: number) =>
      Effect.gen(function* () {
        let left = milliseconds
        while (left > 0) {
          const step = Math.min(FELT_POLL_MS, left)
          yield* Effect.sleep(Duration.millis(step))
          left -= step
          if (yield* feltPending(sessionID)) return true
        }
        return false
      })
    const driveNudge = (sessionID: SessionSchema.ID, agentID: string | undefined, message: string) =>
      deliverNudges(sessionID, agentID, {
        type: "goal-drive",
        id: `${sessionID}:${Date.now()}:${driveRounds++}`,
        values: { GOAL_DRIVE: message },
      })
    const harnessConfig = Effect.fn("SessionRunner.harnessConfig")(function* (officerID?: AgentV2.ID) {
      const officer = officerID === undefined ? undefined : (yield* agents.select(officerID)).info
      const derived = HarnessConfig.withOfficer(
        HarnessConfig.derive(yield* config.entries(), {
          shell: Shell.agentDefault(),
        }),
        { qualityConfig: officer?.qualityConfig, context: officer?.context as HarnessConfig.OfficerLayer["context"] },
      )
      return {
        ...derived,
        compaction: SessionCompaction.make({
          events,
          llm,
          scheduler,
          override: officer?.compaction as Parameters<typeof SessionCompaction.settings>[0],
          defaults: Config.latest(derived.entries, "compaction") as Parameters<typeof SessionCompaction.settings>[1],
          prefixHash: (sessionID, prefixSeq) => SessionHistory.prefixHash(db, sessionID, prefixSeq).pipe(Effect.orDie),
          liveness: HarnessConfig.providerLivenessOf(derived),
          runningShells: (sessionID) => BashJobs.listRunning(db, [sessionID]),
        }),
      }
    })
    type Harness = HarnessConfig.Derived & { readonly compaction: ReturnType<typeof SessionCompaction.make> }
    const appProcess = yield* AppProcess.Service
    const plugins = yield* PluginV2.Service
    const runQualityCheck = Effect.fn("SessionRunner.qualityCheck")(function* (
      sessionID: SessionSchema.ID,
      agentID: string | undefined,
      shell: string,
      check: { readonly label: string; readonly command: string; readonly timeoutMs?: number },
    ) {
      const evidence = (
        outcome: SessionQualityCheck.Outcome,
        rest: {
          readonly at: number
          readonly exitCode?: number
          readonly timedOut?: boolean
          readonly durationMs?: number
        },
      ) =>
        SessionQualityCheck.record(db, {
          sessionID,
          label: check.label,
          command: check.command,
          outcome,
          ...rest,
        }).pipe(
          Effect.catchCause((cause) =>
            Log.event("session.quality.check.errored", {
              "session.id": sessionID,
              "session.cause": Log.fault(cause),
            }),
          ),
        )
      const policy = CalloutPolicy.qualityGate(check.timeoutMs ?? 60_000)
      const command = ChildProcess.make(check.command, [], {
        cwd: location.directory,
        shell,
        stdin: "ignore",
        detached: process.platform !== "win32",
        forceKillAfter: Duration.seconds(3),
      })
      const startedAt = yield* Clock.currentTimeMillis
      const result = yield* appProcess
        .run(command, {
          combineOutput: true,
          timeout: Duration.millis(policy.timeoutMs),
          maxOutputBytes: 32_768,
        })
        .pipe(
          Effect.map((run) => ({ ok: true as const, run })),
          Effect.catchTag("AppProcessError", (error) => Effect.succeed({ ok: false as const, error })),
        )
      const failed = !result.ok
        ? {
            output: String(result.error.stderr ?? result.error.message ?? ""),
            timedOut: /Timed out/i.test(
              String((result.error.cause as { message?: string } | undefined)?.message ?? ""),
            ),
          }
        : result.run.exitCode !== 0
          ? { output: result.run.output?.toString("utf8") ?? "", exit: result.run.exitCode }
          : undefined
      const finishedAt = yield* Clock.currentTimeMillis
      if (!failed) {
        yield* Log.event("session.quality.check.passed", {
          "session.id": sessionID,
          "session.quality.label": check.label,
        })
        yield* evidence("passed", {
          at: finishedAt,
          durationMs: finishedAt - startedAt,
          ...(result.ok ? { exitCode: result.run.exitCode } : {}),
        })
        return false
      }
      yield* Log.event("session.quality.check.failed", {
        "session.id": sessionID,
        "session.quality.label": check.label,
      })
      yield* evidence("failed", {
        at: finishedAt,
        durationMs: finishedAt - startedAt,
        ...("exit" in failed && typeof failed.exit === "number" ? { exitCode: failed.exit } : {}),
        ...(failed.timedOut === true ? { timedOut: true } : {}),
      })
      yield* deliverNudges(sessionID, agentID, {
        type: "quality-failed",
        id: `${sessionID}:${check.label}:${finishedAt}`,
        values: { QUALITY_FAILURE: Quality.failureMessage({ label: check.label, command: check.command, ...failed }) },
      })
      return true
    })
    const getSession = Effect.fn("SessionRunner.getSession")(function* (sessionID: SessionSchema.ID) {
      const session = yield* store.get(sessionID)
      if (!session) return yield* Effect.die(`Session not found: ${sessionID}`)
      return session
    })

    const getContext = Effect.fn("SessionRunner.getContext")(function* (sessionID: SessionSchema.ID) {
      return yield* store.context(sessionID)
    })

    const NUDGE_JUDGE_MAX_TOKENS = 512
    const judgeNudge = Effect.fn("SessionRunner.nudgeJudge")(function* (
      sessionID: SessionSchema.ID,
      hook: Nudge.ModelHook,
    ) {
      const prefix = sessionPrefixes.get(sessionID)
      const extended = prefix === undefined ? undefined : extendPrefix(prefix, yield* getContext(sessionID))
      if (prefix === undefined || extended === undefined) {
        yield* Log.event("session.nudge.judge.deferred", {
          "session.id": sessionID,
          "session.nudge.judge.prefix": prefix === undefined ? "none" : "stale",
        })
        return ""
      }
      const request = PostfixPrompt.append(
        extended,
        hook.type === "ask" ? Nudge.askPrompt(hook.question) : Nudge.bodyPrompt(hook.request),
        { maxTokens: NUDGE_JUDGE_MAX_TOKENS, disableTools: true },
      )
      return yield* inTurnPhase(
        sessionID,
        "nudge-judge",
        ShortAnswer.generate({
          request,
          liveness: HarnessConfig.providerLivenessOf(yield* harnessConfig()),
          guard: prefix.guard,
          llm,
          reasoningBudget: hook.type === "ask" ? 0 : 128,
          scheduler,
          seat: prefix.seat,
        }),
      )
    })

    const VOICE_HOLD_GRACE_MS = 800
    const awaitVoice = Effect.fnUntraced(function* (sessionID: SessionSchema.ID, agent: string | undefined) {
      if (agent === undefined) return
      const officer = yield* agents.get(AgentV2.ID.make(agent)).pipe(Effect.orElseSucceed(() => undefined))
      if ((officer as { readonly voice?: unknown } | undefined)?.voice !== true) return
      const userWrote = SessionInput.hasPendingFromOperator(db, sessionID).pipe(Effect.orElseSucceed(() => false))
      if ((yield* VoiceHold.heldUntil(db, sessionID)) === undefined) yield* Effect.sleep(Duration.millis(VOICE_HOLD_GRACE_MS))
      const waited = yield* VoiceHold.waitForVoice(db, sessionID, userWrote)
      if (waited >= 1_000) yield* Log.event("session.voice.waited", { "session.id": sessionID, "session.voice.waited.ms": waited })
    })
    const EMOTION_MAX_TOKENS = 512
    const ONE_EMOTION_MAX_TOKENS = 64
    const officerSettings = (officer: unknown) =>
      (officer ?? {}) as {
        readonly voice?: unknown
        readonly voiceEmotional?: unknown
        readonly visualDelivery?: unknown
        readonly emojiReactions?: unknown
        readonly touchDelivery?: unknown
        readonly visceralMode?: unknown
        readonly worldActions?: unknown
        readonly visceralDiary?: unknown
        readonly visceralReminders?: unknown
        readonly visceralMessenger?: unknown
        readonly visceralBlockOperator?: unknown
        readonly visceralSound?: unknown
        readonly soundAutoplay?: unknown
        readonly visceralTools?: unknown
        readonly diaryPageChars?: unknown
        readonly diaryKeywordsMin?: unknown
        readonly diaryKeywordsMax?: unknown
        readonly recentDiaryTokens?: unknown
      }
    const speaksEmotion = (officer: unknown): boolean => {
      const settings = officerSettings(officer)
      return settings.voice === true && settings.voiceEmotional !== false
    }
    const expressesEmotion = (officer: unknown): boolean =>
      !AffectRun.on(officer) && (speaksEmotion(officer) || officerSettings(officer).visualDelivery === true)
    const withNote = (result: ToolResultValue, note: string): ToolResultValue =>
      result.type === "content"
        ? { type: "content", value: [...result.value, { type: "text", text: note }] }
        : {
            type: result.type === "error" ? "error" : "text",
            value: `${typeof result.value === "string" ? result.value : JSON.stringify(result.value)}\n\n${note}`,
          }
    const visceralFlags = (officer: unknown, touches: readonly Touch.Kind[]): Visceral.Enabled => {
      if (officer === undefined || AgentV2.kindOf(officer as never) === "human") return Visceral.NONE
      const settings = officerSettings(officer)
      if (settings.visceralMode !== true) return Visceral.NONE
      return {
        emotion: expressesEmotion(officer),
        react: settings.emojiReactions === true,
        touch: settings.touchDelivery === true ? touches : [],
        calc: true,
        act: Visceral.actVerbs(settings.worldActions),
        diary: settings.visceralDiary !== false,
        reminders: settings.visceralReminders !== false,
        messenger: settings.visceralMessenger === true,
        blockOperator: settings.visceralBlockOperator === true,
        sound: settings.visceralSound !== false,
      }
    }
    const toolsAsViscerals = (officer: unknown): boolean =>
      Visceral.enabled(visceralFlags(officer, [])).length > 0 && officerSettings(officer).visceralTools === true
    const sensedFor = (officer: unknown): ToLLMSensed | undefined => {
      if (visceralFlags(officer, []).messenger !== true) return undefined
      const settings = officerSettings(officer)
      return {
        messenger: (origin, text) =>
          origin.chatKind === undefined || origin.chatKind === "dm"
            ? Visceral.messengerSense(Visceral.platformOf(origin.driver), origin.senderName, text, origin.firstContact === true)
            : Visceral.messengerSense(
                Visceral.platformOf(origin.driver),
                origin.chatTitle ?? origin.chatID,
                `${origin.senderName}: ${text}`,
                origin.firstContact === true,
              ),
      }
    }
    const diaryStore = Diary.store(db)
    const compactionDiary = (
      agentID: string | undefined,
      officer: unknown,
    ): Effect.Effect<SessionCompaction.DiaryExtract | undefined> =>
      Effect.gen(function* () {
        if (agentID === undefined || visceralFlags(officer, []).diary !== true) return undefined
        const settings = officerSettings(officer)
        const caps = Diary.capsOf(settings)
        const keywords = Diary.Extract.keywordsOf(settings)
        const clock = InstanceClock.clockOf(yield* InstanceClock.offset(db))
        const now = clock()
        const page = yield* diaryStore.page(agentID, Diary.dayAt(now))
        const operator = Operator.ownerName(yield* agents.get(AgentV2.OWNER_ID).pipe(Effect.orElseSucceed(() => undefined)))
        return {
          ask: Diary.Extract.ask({ chars: caps.chars, keywords, now, operator, todayPage: page?.text }),
          outputTokens: Diary.Extract.outputTokensOf(caps.chars),
          lay: (extracted: string) =>
            Diary.Extract.layInto({ store: diaryStore, agent: agentID, extracted, chars: caps.chars, keywords, at: clock() }).pipe(
              Effect.flatMap((written) =>
                Log.event("session.compaction.diary", {
                  "agent.id": agentID,
                  "compaction.diary.lines": written.laid,
                  "compaction.diary.repeats": written.repeats,
                  "compaction.diary.offered": extracted.length,
                }),
              ),
            ),
        }
      })
    const VISCERAL_SAME_ACT_MS = 20_000
    const recentViscerals = new Map<string, Map<string, { readonly at: number; readonly result: string }>>()
    const sameAct = (sessionID: string, source: string, now: number): string | undefined => {
      const recent = recentViscerals.get(sessionID)?.get(source)
      return recent !== undefined && now - recent.at < VISCERAL_SAME_ACT_MS ? recent.result : undefined
    }
    const rememberAct = (sessionID: string, source: string, result: string, now: number) => {
      if (recentViscerals.size >= MAX_PACED_MESSAGES && !recentViscerals.has(sessionID)) recentViscerals.clear()
      const acts = recentViscerals.get(sessionID) ?? new Map<string, { readonly at: number; readonly result: string }>()
      for (const [known, act] of acts) if (now - act.at >= VISCERAL_SAME_ACT_MS) acts.delete(known)
      acts.set(source, { at: now, result })
      recentViscerals.set(sessionID, acts)
    }
    const declaredFeelings = new Map<string, string>()
    const rememberDeclared = (messageID: string, emotion: string) => {
      if (declaredFeelings.size >= MAX_PACED_MESSAGES) declaredFeelings.clear()
      declaredFeelings.set(messageID, emotion)
    }
    const noteEmotion = Effect.fn("SessionRunner.emotion")(function* (input: {
      readonly sessionID: SessionSchema.ID
      readonly agent: string | undefined
      readonly prefix: SessionPrefix
      readonly messageID: SessionMessage.ID
      readonly reply: string
    }) {
      const reply = input.reply.trim()
      if (reply === "" || input.agent === undefined) return
      const officer = yield* agents.get(AgentV2.ID.make(input.agent)).pipe(Effect.orElseSucceed(() => undefined))
      if (!expressesEmotion(officer)) return
      const asked = Emotion.judged(reply)
      const lastSentence = Sentence.split(reply).at(-1)
      if (lastSentence === undefined) return
      const context = yield* getContext(input.sessionID)
      const extended = extendPrefix(input.prefix, context)
      const declared = declaredFeelings.get(input.messageID)
      const liveness = HarnessConfig.providerLivenessOf(yield* harnessConfig())
      const ask = (prompt: string, maxTokens: number) =>
        extended === undefined
          ? Effect.succeed("")
          : ShortAnswer.generate({
              request: PostfixPrompt.append(extended, prompt, { maxTokens, temperature: 0, disableTools: true }),
              liveness,
              guard: input.prefix.guard,
              llm,
              reasoningBudget: 0,
              scheduler,
              seat: input.prefix.seat,
            })
      const emotion =
        declared ?? Emotion.pickOne(yield* ask(Emotion.lastSentencePrompt(lastSentence), ONE_EMOTION_MAX_TOKENS)).id
      const sentences = speaksEmotion(officer)
        ? Emotion.readSentences(yield* ask(Emotion.sentencesPrompt(asked), EMOTION_MAX_TOKENS), asked)
        : []
      pacedMessages.delete(input.messageID)
      declaredFeelings.delete(input.messageID)
      yield* Log.event("session.emotion.read", {
        "session.id": input.sessionID,
        "session.emotion": emotion,
        "session.emotion.sentences": sentences.map((sentence) => sentence.emotion).join(","),
        "session.emotion.prefix": extended === undefined ? "stale" : "live",
      })
      yield* events.publish(SessionEvent.EmotionRead, {
        sessionID: input.sessionID,
        messageID: input.messageID,
        timestamp: yield* DateTime.now,
        emotion,
        sentences,
      })
    }, Effect.catchCause(() => Effect.void))
    const spokenReply = (context: readonly SessionMessage.Message[]) => {
      for (let index = context.length - 1; index >= 0; index--) {
        const message = context[index]!
        if (message.type !== "assistant") continue
        if (message.emotion !== undefined && !pacedMessages.has(message.id)) return undefined
        const reply = message.content
          .flatMap((part) => (part.type === "text" ? [stripAutomatedEcho(part.text)] : []))
          .filter((text) => text.trim().length > 0)
          .join(String.fromCharCode(10))
        return reply.trim() === "" ? undefined : { messageID: message.id, reply }
      }
      return undefined
    }

    const pacedMessages = new Set<string>()
    const rememberPaced = (messageID: string) => {
      if (pacedMessages.size >= MAX_PACED_MESSAGES) pacedMessages.clear()
      pacedMessages.add(messageID)
    }
    const MAX_PACED_MESSAGES = 500
    const latestFelt = (context: readonly SessionMessage.Message[]): string | undefined => {
      for (let index = context.length - 1; index >= 0; index--) {
        const message = context[index]!
        if (message.type === "assistant" && message.emotion !== undefined) return message.emotion
      }
      return undefined
    }
    const provisionNudged = new Set<string>()

    const liveTurnTimings = new Map<string, TurnTiming.Recorder>()
    const inTurnPhase = <A, E, R>(
      sessionID: string,
      phase: SessionMessage.TurnPhase,
      effect: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E, R> =>
      Effect.suspend(() => {
        const timing = liveTurnTimings.get(sessionID) ?? TurnTiming.make()
        const publish = Effect.suspend(() =>
          events.publish(SessionStatusEvent.Status, {
            sessionID: SessionSchema.ID.make(sessionID),
            status: { type: "busy", timing: timing.live() },
          }),
        ).pipe(Effect.ignore)
        return Effect.acquireUseRelease(
          Effect.sync(() => timing.begin(phase)).pipe(Effect.tap(() => publish)),
          () => effect,
          (close) => Effect.sync(close).pipe(Effect.andThen(publish)),
        )
      })

    interface SessionPrefix {
      readonly request: LLMRequest
      readonly guard: SessionRunnerModel.DispatchGuard
      readonly seat: SessionScheduler.AdmitInput
      readonly through: SessionMessage.ID | undefined
      readonly render: (messages: readonly SessionMessage.Message[]) => readonly Message[]
    }
    const MAX_SESSION_PREFIXES = 64
    const sessionPrefixes = new Map<string, SessionPrefix>()
    const rememberPrefix = (sessionID: string, prefix: SessionPrefix) => {
      sessionPrefixes.delete(sessionID)
      if (sessionPrefixes.size >= MAX_SESSION_PREFIXES)
        sessionPrefixes.delete(sessionPrefixes.keys().next().value!)
      sessionPrefixes.set(sessionID, prefix)
    }
    const extendPrefix = (
      prefix: SessionPrefix,
      context: readonly SessionMessage.Message[],
    ): LLMRequest | undefined => {
      const index = prefix.through === undefined ? -1 : context.findIndex((message) => message.id === prefix.through)
      if (prefix.through !== undefined && index < 0) return undefined
      const tail = prefix.render(context.slice(index + 1))
      return tail.length === 0
        ? prefix.request
        : LLM.updateRequest(prefix.request, { messages: [...prefix.request.messages, ...tail] })
    }
    const tokenCollectors = new Map<string, { readonly messageID: string; readonly collector: TokenTrace.Collector }>()
    const perplexitySampled = new Map<string, number>()
    const perplexityFelt = new Map<string, Perplexity.Grade>()
    const tokenScoresMissing = new Map<string, string>()
    const geneSharesMissing = new Map<string, string>()
    const tokenNoticesGiven = new Set<string>()
    const contextReadThrough = new Map<string, number>()
    const flushTokenScores = (sessionID: string) =>
      Effect.gen(function* () {
        const held = tokenCollectors.get(sessionID)
        if (held === undefined) return
        for (const drained of held.collector.drain())
          yield* TokenTrace.record(db, { sessionID, messageID: held.messageID, channel: drained.channel, scores: drained.scores })
      })
    const measuredPerplexity = (sessionID: string, settings: Perplexity.Settings) =>
      Effect.gen(function* () {
        const after = perplexitySampled.get(sessionID) ?? (yield* TokenTrace.latest(db, sessionID))
        const fresh = yield* TokenTrace.since(db, sessionID, after)
        perplexitySampled.set(sessionID, fresh.at(-1)?.id ?? after)
        const written = fresh.filter((entry) => TokenTrace.WRITTEN.includes(entry.channel))
        return Perplexity.measuredGrade(Perplexity.sampleOf(written.map((entry) => entry.scores)), settings)
      })
    const selfAssessedPerplexity = (sessionID: string, model: Model, context: readonly SessionMessage.Message[]) =>
      Effect.gen(function* () {
        const prefix = prefixForModel(sessionPrefixes.get(sessionID), model)
        const extended = prefix === undefined ? undefined : extendPrefix(prefix, context)
        if (prefix === undefined || extended === undefined) return undefined
        const answer = yield* ShortAnswer.generate({
          request: PostfixPrompt.append(extended, Perplexity.SELF_ASSESS_PROMPT, {
            maxTokens: PERPLEXITY_SELF_ASSESS_TOKENS,
            temperature: 0,
            disableTools: true,
          }),
          liveness: HarnessConfig.providerLivenessOf(yield* harnessConfig()),
          guard: prefix.guard,
          llm,
          reasoningBudget: 0,
          scheduler,
          seat: prefix.seat,
        })
        return Perplexity.selfAssessedGrade(answer)
      }).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
    const perplexitySensation = (input: {
      readonly sessionID: string
      readonly model: Model
      readonly context: readonly SessionMessage.Message[]
      readonly settings: Perplexity.Settings
    }) =>
      Effect.gen(function* () {
        const measured = input.settings.measured ? yield* measuredPerplexity(input.sessionID, input.settings) : undefined
        const assessed = input.settings.selfAssess
          ? yield* selfAssessedPerplexity(input.sessionID, input.model, input.context)
          : undefined
        const grade = Perplexity.stronger(measured, assessed)
        if (grade === undefined) return undefined
        const previous = perplexityFelt.get(input.sessionID)
        perplexityFelt.set(input.sessionID, grade)
        yield* Log.event("session.perplexity.sampled", {
          "session.id": input.sessionID,
          "session.perplexity.grade": grade,
          "session.perplexity.measured": measured ?? "none",
          "session.perplexity.assessed": assessed ?? "none",
        })
        return grade === previous ? undefined : Perplexity.sensation(grade)
      })
    const tokenNoticesDue = (
      sessionID: string,
      modelKey: string,
      modelName: string,
      wanted: { readonly perplexity: boolean; readonly genes: boolean },
    ): readonly string[] => {
      const due: string[] = []
      const scoresMissing = tokenScoresMissing.get(sessionID) === modelKey
      for (const [missing, notice, kind] of [
        [wanted.perplexity && scoresMissing, Perplexity.UNSUPPORTED_NOTICE, "perplexity"],
        [wanted.genes && (scoresMissing || geneSharesMissing.get(sessionID) === modelKey), GeneStatistics.UNSUPPORTED_NOTICE, "genes"],
      ] as const) {
        const given = `${kind}|${sessionID}|${modelKey}`
        if (!missing || tokenNoticesGiven.has(given)) continue
        tokenNoticesGiven.add(given)
        due.push(notice(modelName))
      }
      return due
    }
    const prefixForModel = (prefix: SessionPrefix | undefined, model: Model): SessionPrefix | undefined =>
      prefix === undefined ||
      String(prefix.request.model.provider) !== String(model.provider) ||
      String(prefix.request.model.id) !== String(model.id)
        ? undefined
        : prefix

    const TOOL_SUMMARY_SYSTEM =
      "You summarize tool output faithfully and briefly. Reply with the summary only — no preamble, no commentary."
    const TOOL_SUMMARY_REASONING_BUDGET = 128
    const TOOL_SUMMARY_ANSWER_TOKENS = 512
    const completeToolOutputSummary = Effect.fn("SessionRunner.toolOutputSummary")(function* (
      model: Parameters<typeof LLM.request>[0]["model"],
      guard: SessionRunnerModel.DispatchGuard,
      seat: SessionScheduler.AdmitInput,
      input: ToolOutputSummary.CompletionInput,
    ) {
      const text = yield* ShortAnswer.generate({
        liveness: HarnessConfig.providerLivenessOf(yield* harnessConfig()),
        model,
        guard,
        llm,
        system: TOOL_SUMMARY_SYSTEM,
        text: input.prompt,
        reasoningBudget: TOOL_SUMMARY_REASONING_BUDGET,
        maxTokens: Math.max(input.maxTokens, TOOL_SUMMARY_ANSWER_TOKENS),
        scheduler,
        seat,
      })
      if (text.trim() === "")
        yield* Log.event("session.tool.summary.empty", {
          "session.id": seat.sessionID,
          "session.summary.cap": input.maxTokens,
        })
      return { text }
    })

    const summarizeToolSettlement = Effect.fn("SessionRunner.summarizeToolSettlement")(function* (
      settlement: ToolRegistry.Settlement,
      model: Parameters<typeof LLM.request>[0]["model"],
      guard: SessionRunnerModel.DispatchGuard,
      seat: SessionScheduler.AdmitInput,
    ) {
      if (settlement.semanticSummarySource === undefined || settlement.output === undefined) return settlement
      const replacement = yield* ToolOutputSummary.summarize({
        source: settlement.semanticSummarySource,
        boundedOutput: settlement.output,
        contextTokens: model.route.defaults.limits?.context ?? 0,
        complete: (input) =>
          inTurnPhase(seat.sessionID, "tool-summary", completeToolOutputSummary(model, guard, seat, input)),
      }).pipe(
        Effect.catchTags({
          "LLM.Error": () => Effect.succeed(undefined),
          "SessionRunnerModel.ModelUnavailableError": () => Effect.succeed(undefined),
        }),
        Effect.timeoutOrElse({
          duration: CalloutPolicy.summarizer.timeoutMs,
          orElse: () => Effect.succeed(undefined),
        }),
      )
      return replacement === undefined ? settlement : { ...settlement, ...replacement }
    })

    const exitGoal = Effect.fn("SessionRunner.exitGoal")(function* (sessionID: SessionSchema.ID) {
      const session = yield* store.get(sessionID).pipe(Effect.orElseSucceed(() => undefined))
      const officer =
        session?.agent === undefined
          ? undefined
          : yield* agents.get(AgentV2.ID.make(session.agent)).pipe(Effect.orElseSucceed(() => undefined))
      if (
        !SessionDrive.unattendedMode({
          operationMode: AgentV2.operationModeOf(officer),
          sessionType: session?.type,
        })
      )
        return undefined
      const component = yield* components.get({ sessionID, kind: "goal" }).pipe(Effect.orElseSucceed(() => undefined))
      return SessionDrive.assignedGoal({ officerGoal: officer?.goal, component: component?.value })
    })

    const auditExit = Effect.fn("SessionRunner.auditExit")(function* (
      sessionID: SessionSchema.ID,
      prefix: SessionPrefix,
      request: FinishAudit.ExitRequest,
      goal?: string,
    ) {
      const bounds = HarnessConfig.providerLivenessOf(yield* harnessConfig())
      const extended = extendPrefix(prefix, yield* getContext(sessionID))
      if (extended === undefined) {
        yield* Log.event("session.finish.audit.unusable", {
          "session.id": sessionID,
          "session.finish.audit.reason": "stale-prefix",
        })
        return "unknown" as const
      }
      const auditRequest = FinishAudit.reviewRequest({
        prefix: extended,
        request,
        ...(goal === undefined ? {} : { goal }),
      })
      const judge = () =>
        ShortAnswer.generate({
          request: auditRequest,
          liveness: bounds,
          guard: prefix.guard,
          llm,
          reasoningBudget: 0,
          scheduler,
          seat: prefix.seat,
          after: "idle",
        })
      const reply = yield* judge()
      const verdict = FinishAudit.verdict(reply)
      if (verdict !== "unknown") return verdict
      yield* Log.event("session.finish.audit.unusable", {
        "session.id": sessionID,
        "session.finish.audit.reason": FinishAudit.reason(reply),
      })
      const retry = yield* judge()
      const retried = FinishAudit.verdict(retry)
      if (retried !== "unknown") return retried
      yield* Log.event("session.finish.audit.unusable", {
        "session.id": sessionID,
        "session.finish.audit.reason": `retry:${FinishAudit.reason(retry)}`,
      })
      return "unknown" as const
    })

    const failInterruptedTools = Effect.fn("SessionRunner.failInterruptedTools")(function* (
      sessionID: SessionSchema.ID,
    ) {
      for (const message of yield* getContext(sessionID)) {
        if (message.type !== "assistant") continue
        for (const tool of message.content) {
          if (tool.type !== "tool" || (tool.state.status !== "pending" && tool.state.status !== "running")) continue
          yield* events.publish(SessionEvent.Tool.Failed, {
            sessionID,
            timestamp: yield* DateTime.now,
            assistantMessageID: message.id,
            callID: tool.id,
            error: { type: "unknown", _tag: "Interrupted", message: interruptedToolMessage(tool.name) },
            provider: {
              executed: tool.provider?.executed === true,
              ...(tool.provider?.metadata === undefined ? {} : { metadata: tool.provider.metadata }),
            },
          })
        }
      }
    })

    const awaitToolFibers = (fibers: FiberSet.FiberSet<void, ToolOutputStore.Error>) =>
      Effect.raceFirst(FiberSet.join(fibers), FiberSet.awaitEmpty(fibers))

    const discoveredImageLimits = SessionRunnerModel.learnedLimits(SessionRunnerModel.LEARNED_IMAGE_LIMIT_MS)
    const setRequests = new Map<
      string,
      {
        readonly asked: boolean
        readonly limit?: number
        readonly named?: ReadonlyArray<string>
      }
    >()
    const setOpened = new Map<string, Set<string>>()
    const setAttempted = new Map<string, Set<string>>()
    const setBarrenBySession = new Map<string, { barren: number; lastOpened: number }>()
    const residentToolPrefix = new Map<string, import("@novaclaw/llm").ToolDefinition[]>()
    const residentToolPrefixBudget = new Map<string, number>()
    const residentToolBudget = new Map<string, number>()
    const deferredToolCatalogue = new Map<string, ReadonlySet<string>>()
    const residentToolCatalogue = new Map<string, ReadonlySet<string>>()
    const promptPrefixEpoch = new Map<string, number>()
    const sessionMapRetention = SessionMapRetention.make([
      setRequests,
      setOpened,
      setAttempted,
      setBarrenBySession,
    ])
    const hydrateDriveState = (sessionID: string) =>
      driveState.load(sessionID).pipe(
        Effect.map((snapshot) => {
          if (snapshot.request) setRequests.set(sessionID, snapshot.request)
          else setRequests.delete(sessionID)
          setOpened.set(sessionID, new Set(snapshot.opened))
          setAttempted.set(sessionID, new Set(snapshot.attempted))
          if (snapshot.barren) setBarrenBySession.set(sessionID, { ...snapshot.barren })
          else setBarrenBySession.delete(sessionID)
        }),
      )
    const flushDriveState = (sessionID: string) => {
      const request = setRequests.get(sessionID)
      const barren = setBarrenBySession.get(sessionID)
      return driveState.save(sessionID, {
        ...(request === undefined ? {} : { request }),
        opened: [...(setOpened.get(sessionID) ?? [])],
        attempted: [...(setAttempted.get(sessionID) ?? [])],
        ...(barren === undefined ? {} : { barren: { ...barren } }),
      })
    }
    const imageLimitKey = (reference: { readonly providerID: string; readonly id: string } | undefined) =>
      reference === undefined ? undefined : `${reference.providerID}/${reference.id}`

    type TurnTransition =
      | { readonly _tag: "ContinueAfterCompaction"; readonly step: number }
      // Overflow compaction completed; rebuild once through the path without overflow recovery.
      | {
          readonly _tag: "ContinueAfterOverflowCompaction"
          readonly step: number
          readonly recovery: OverflowRecovery
        }
      // The endpoint named its image cap; re-lower this same turn under it. Distinct from the
      // overflow arm because the recovery differs: compaction summarises TEXT and removes no image.
      | { readonly _tag: "RetryUnderImageBudget"; readonly step: number }
      // The endpoint told us it does not know `repetition_penalty`; re-resolve this same turn with
      // the unattended floor omitted. Distinct from the image arm only in what it drops.
      | { readonly _tag: "RetryWithoutRepetitionFloor"; readonly step: number }
      // The endpoint refused the request for a missing session identity; re-resolve this same turn
      // with the header its own 400 named. Distinct from the repetition arm only in what it ADDS.
      | { readonly _tag: "RetryWithSessionAffinity"; readonly step: number }
      | { readonly _tag: "RetryOnReplacedModel"; readonly step: number }

    class TurnTransitionError extends Error {
      constructor(readonly transition: TurnTransition) {
        super()
      }
    }

    const continueAfterCompaction = (step: number) => new TurnTransitionError({ _tag: "ContinueAfterCompaction", step })
    const retryUnderImageBudget = (step: number) => new TurnTransitionError({ _tag: "RetryUnderImageBudget", step })
    const retryWithoutRepetitionFloor = (step: number) =>
      new TurnTransitionError({ _tag: "RetryWithoutRepetitionFloor", step })
    const retryWithSessionAffinity = (step: number) =>
      new TurnTransitionError({ _tag: "RetryWithSessionAffinity", step })
    const retryOnReplacedModel = (step: number) => new TurnTransitionError({ _tag: "RetryOnReplacedModel", step })
    type OverflowRecovery = {
      readonly plan: OverflowRecoveryPolicy.Compress
      readonly failure: ProviderErrorEvent
      readonly failedRoute: OverflowRecoveryPolicy.CalibrationRoute
    }

    const overflowProviderError = (failure: unknown): ProviderErrorEvent | undefined => {
      if (failure !== undefined && LLMEvent.is.providerError(failure)) return failure
      if (!(failure instanceof LLMError) || failure.reason._tag !== "InvalidRequest") return undefined
      return LLMEvent.providerError({
        message: failure.reason.message,
        ...(failure.reason.classification === undefined ? {} : { classification: failure.reason.classification }),
        retryable: false,
        ...(failure.reason.providerMetadata === undefined ? {} : { providerMetadata: failure.reason.providerMetadata }),
      })
    }

    const continueAfterOverflowCompaction = (step: number, recovery: OverflowRecovery) =>
      new TurnTransitionError({ _tag: "ContinueAfterOverflowCompaction", step, recovery })

    const materializeCoordination = (
      sessionID: SessionSchema.ID,
      agentID: string,
      roster: ReadonlyArray<AgentV2.Info>,
    ): Effect.Effect<ReadonlyMap<string, string>> =>
      Effect.gen(function* () {
        const reports = AgentV2.directReports(agentID, roster)
        const tasks = yield* Coordination.taskMap(db, [agentID, ...reports.map((candidate) => String(candidate.id))])
        const snapshot = Coordination.snapshotOf(tasks)
        yield* components
          .put({ sessionID, kind: "coordination_prompt", value: snapshot, system: true })
          .pipe(Effect.catchCause(() => Effect.void))
        return Coordination.tasksOf(snapshot) ?? new Map<string, string>()
      })

    const coordinationTaskSnapshot = (
      sessionID: SessionSchema.ID,
      agentID: string,
      roster: ReadonlyArray<AgentV2.Info>,
    ): Effect.Effect<ReadonlyMap<string, string>> =>
      Effect.gen(function* () {
        const stored = yield* components.get({ sessionID, kind: "coordination_prompt" }).pipe(
          Effect.map((entry) => Coordination.tasksOf(entry?.value)),
          Effect.orElseSucceed(() => undefined),
        )
        return stored ?? (yield* materializeCoordination(sessionID, agentID, roster))
      })

    const todoTaskSnapshot = (sessionID: SessionSchema.ID): Effect.Effect<string | undefined> =>
      Effect.gen(function* () {
        const stored = yield* components.get({ sessionID, kind: "todo_prompt" }).pipe(
          Effect.map((entry) => entry?.value),
          Effect.orElseSucceed(() => undefined),
        )
        if (stored === undefined) return undefined
        const decoded = Schema.decodeUnknownOption(SessionComponentRegistry.TodoPrompt)(stored)
        return Option.isSome(decoded) ? decoded.value.text : undefined
      })

    const materializeTodo = (sessionID: SessionSchema.ID): Effect.Effect<void> =>
      Effect.gen(function* () {
        const text = SessionTodo.renderBoard(yield* SessionTodo.readTodos(db, sessionID))
        yield* components
          .put({ sessionID, kind: "todo_prompt", value: { text: text ?? "" }, system: true })
          .pipe(Effect.catchCause(() => Effect.void))
      })

    const renderPrompt = (
      session: {
        readonly id: SessionSchema.ID
        readonly parentID?: SessionSchema.ID | undefined
        readonly agent?: AgentV2.ID | undefined
        readonly location?: { readonly directory: string } | undefined
      },
      agent: AgentV2.Selection,
      shortChat: boolean,
      sessionType: string | undefined,
    ) =>
      Effect.gen(function* () {
        yield* SystemContext.initialize(yield* systemContext.load()).pipe(Effect.orElseSucceed(() => undefined))
        const declared = AgentV2.kindOf(agent.info)
        const kind: PromptManager.Kind = declared === "human" ? "human" : shortChat ? "chat" : "agent"
        const roster = yield* agents.all()
        const scratch = agent.id ? Scratch.forAgent(String(agent.id)) : undefined
        const parentAgent = session.parentID
          ? yield* effective.resolve(session.parentID).pipe(
              Effect.flatMap((parent) => agents.select(parent.agent as typeof session.agent)),
              Effect.orElseSucceed(() => undefined),
            )
          : undefined
        const configuredSuperior = AgentV2.resolveSuperior(String(agent.id), agent.info?.superior, roster, {
          includePaused: true,
        })
        const superiorName =
          parentAgent !== undefined
            ? (parentAgent.info?.name ?? String(parentAgent.id))
            :
              (configuredSuperior?.name ?? (String(agent.id) === AgentV2.NOVA_ID ? undefined : "Nova"))
        const role = parentAgent === undefined ? "agent" : "worker"
        const directReports = role === "agent" ? AgentV2.directReports(agent.id, roster) : []
        const boardAgent = role === "agent" && agent.info?.service !== true && kind === "agent"
        const taskByAgent = boardAgent
          ? yield* coordinationTaskSnapshot(session.id, String(agent.id), roster)
          : new Map<string, string>()
        const subordinates =
          role === "agent"
            ? directReports.map((candidate) => ({
                name: candidate.name ?? String(candidate.id),
                task: taskByAgent.get(String(candidate.id)),
              }))
            : []
        const jobInstructions =
          agent.info?.system ??
          (kind !== "agent" || shortChat || agent.info === undefined ? undefined : OfficerPrompt.DEFAULT_OFFICER_PROMPT)
        const goalEntry = yield* components.get({ sessionID: session.id, kind: "goal" }).pipe(
          Effect.map((entry) => entry?.value),
          Effect.orElseSucceed(() => undefined),
        )
        const unattended = SessionDrive.unattendedMode({
          operationMode: AgentV2.operationModeOf(agent.info),
          sessionType,
        })
        const durablePrompt = yield* components.get({ sessionID: session.id, kind: "durable_prompt" }).pipe(
          Effect.map((entry) => entry?.value),
          Effect.orElseSucceed(() => undefined),
        )
        const directory = session.location?.directory
        const admitted = yield* ContextManager.sourceValue(db, session.id, PROMPT_CONTEXT_KEY, PROMPT_CONTEXT_CODEC)
        const grounding =
          admitted !== undefined && admitted.grounding.directory === directory && admitted.grounding.scratch === scratch
            ? admitted.grounding
            : admitted !== undefined && admitted.grounding.directory === directory
              ? {
                  ...admitted.grounding,
                  scratch,
                  workLog: scratch === undefined ? undefined : yield* Effect.promise(() => OldContext.existing(scratch)),
                }
              : yield* Effect.gen(function* () {
                const listing =
                  directory === undefined || directory.trim().length === 0
                    ? undefined
                    : yield* Effect.promise(() => ProjectGrounding.readListing(directory, 256))
                const workLog = scratch === undefined ? undefined : yield* Effect.promise(() => OldContext.existing(scratch))
                return {
                  directory,
                  scratch,
                  projectFiles: listing?.entries.map((entry) => (entry.directory ? `${entry.name}/` : entry.name)),
                  workLog,
                }
              })
        const platform = Shell.agentPlatform()
        const operatorName = Operator.nameIn(roster)
        const text = Template.fill(PromptManager.generate({
          kind,
          name: agent.info?.name,
          title: agent.info?.title,
          superior: superiorName,
          subordinates,
          personality: agent.info?.personality,
          jobInstructions,
          os: platform.os,
          kernelRelease: platform.kernelRelease,
          arch: platform.arch,
          shell: Shell.agentDefault(),
          owner: operatorName,
          scratch,
          goal: SessionDrive.assignedGoal({
            officerGoal: agent.info?.goal,
            component: goalEntry,
          }),
          task: boardAgent ? taskByAgent.get(String(agent.id)) : undefined,
          taskBoard: boardAgent,
          checklist: kind === "agent" && !shortChat ? yield* todoTaskSnapshot(session.id) : undefined,
          unattended,
          memoText: Durable.textOf(durablePrompt),
          project:
            directory !== undefined && scratch !== undefined && Scratch.sameFolder(directory, scratch) ? scratch : directory,
          projectFiles: grounding.projectFiles,
          workLog: grounding.workLog,
          toolsAsViscerals: toolsAsViscerals(agent.info),
          senses: kind === "agent" && !shortChat ? FeltTime.prompt(FeltTime.settingsOf(agent.info)) : undefined,
          viscerals: Visceral.promptSection(
            Visceral.enabled(visceralFlags(agent.info, yield* TouchKinds.offered(db))),
            operatorName,
            { feelings: AffectRun.on(agent.info) },
          ),
        }), { OPERATOR_NAME: operatorName })
        return { text, grounding }
      })

    const promptContext = (prompt: typeof PROMPT_CONTEXT_VALUE.Type): SystemContext.SystemContext => {
      if (prompt.text.length === 0) return SystemContext.empty
      return SystemContext.make({
        key: PROMPT_CONTEXT_KEY,
        codec: PROMPT_CONTEXT_CODEC,
        load: Effect.succeed(prompt),
        baseline: (value) => value.text,
        update: (previous, current) => PromptDelta.render(previous.text, current.text),
        announce: (previous, current) => !PromptManager.environmentOnly(previous.text, current.text),
        equivalent: (left, right) => left.text === right.text,
      })
    }

    const prepareTurn = Effect.fn("SessionRunner.prepareTurn")(function* (
      sessionID: SessionSchema.ID,
      options: {
        readonly promotion?: SessionInput.Delivery | undefined
        readonly onFailure?: ((error: unknown) => Effect.Effect<void>) | undefined
        readonly recoveryWait?: SessionRunnerModel.ResolveOptions["recoveryWait"]
      } = {},
    ) {
      const onFailure = options.onFailure
      const tap = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        onFailure === undefined ? effect : effect.pipe(Effect.tapError(onFailure))
      const session = yield* getSession(sessionID)
      if (session.location.directory !== location.directory || session.location.workspaceID !== location.workspaceID)
        return undefined
      yield* plugins.ready.pipe(
        Effect.timeoutOrElse({
          duration: "30 seconds",
          orElse: () =>
            Effect.die(new Error("Initial plugin and permission policy boot did not finish within 30 seconds")),
        }),
      )
      const resolution = yield* tap(effective.resolution(session.id))
      const config = resolution.config
      const agent = yield* tap(agents.select(config.agent as typeof session.agent))
      const prompt = yield* tap(renderPrompt(session, agent, ShortChat.enabled(config.shortChat), config.type))
      const context = Effect.succeed(promptContext(prompt))
      const initialized = yield* ContextManager.initialize(db, context, session.id)
      const standingPrompt =
        initialized === undefined
          ? yield* ContextManager.sourceValue(db, session.id, PROMPT_CONTEXT_KEY, PROMPT_CONTEXT_CODEC).pipe(
              Effect.orElseSucceed(() => undefined),
            )
          : undefined
      const visceralsChanged =
        standingPrompt !== undefined && Visceral.paletteIn(standingPrompt.text) !== Visceral.paletteIn(prompt.text)
      let promoted = 0
      if (options.promotion) {
        const cutoff = yield* EventV2.latestSequence(db, session.id)
        if (options.promotion === "steer") promoted = yield* SessionInput.promoteSteers(db, events, session.id, cutoff)
        if (options.promotion === "queue") {
          promoted += Number(yield* SessionInput.promoteNextQueued(db, events, session.id))
          promoted += yield* SessionInput.promoteSteers(db, events, session.id, cutoff)
        }
      }
      const system =
        initialized ??
        (yield* tap(
          ContextManager.prepare(
            db,
            events,
            context,
            session.id,
            (update) =>
              SessionExecutionAttempt.contextUpdatedCurrent({ ...update.data, snapshot: update.snapshot }, () =>
                ContextManager.publishUpdate(db, events, update.data, update.snapshot),
              ),
            undefined,
            visceralsChanged,
          ),
        ))
      const modelSession = {
        ...session,
        model: config.model as typeof session.model,
        device: config.device,
      }
      const resolvedModel = yield* tap(
        models.resolveWithDevice(modelSession, {
          requested: session.model !== undefined,
          taxonomy: agent.info?.needsTaxonomy,
          requiredCapabilities: ShortChat.enabled(config.shortChat) ? {} : { tools: true },
          recoveryWait: options.recoveryWait,
          ...(config.noSubstitute === true ? { noSubstitute: true } : {}),
          ...(schedulerSliceMs(config) === undefined ? {} : { sliceMs: schedulerSliceMs(config)! }),
          sliceHeld: (deviceKey) => scheduler.sliceHeld({ sessionID: session.id, deviceKey }),
        }),
      )
      const model = resolvedModel.model
      const entries = yield* SessionHistory.entriesForRunner(db, session.id, system.baselineSeq, system.compaction)
      return {
        session,
        config,
        officer: resolution.defaults,
        agent,
        system,
        modelSession,
        model,
        ran: resolvedModel.ran,
        substituted: resolvedModel.substituted,
        scheduledDevice: resolvedModel.device,
        entries,
        promoted,
      }
    })

    const summaryRetryMessage = (failure: SessionCompaction.SummaryFailure): string => {
      switch (failure) {
        case "provider-error":
          return "The model failed while writing the summary. Nothing was folded; asking again…"
        case "prefill-timeout":
          return "The model is still reading the conversation. Nothing was folded; asking again, and it resumes where it left off…"
        case "empty-answer":
          return "The model returned an empty summary. Nothing was folded; asking again…"
        case "model-unavailable":
          return "The model is unavailable for the summary. Nothing was folded; waiting for it or a substitute…"
        case "no-free-slot":
          return "No free slot on the model for the summary yet. Nothing was folded; still queued…"
        case "slice-ended":
          return "The model was handed to another chat mid-summary. Nothing was folded; asking again…"
      }
    }

    const summaryViscerals = Effect.fnUntraced(function* (agentID: AgentV2.ID | undefined, officer: unknown, context: number | undefined) {
      const definitions = Visceral.enabled(visceralFlags(officer, [])).filter(Visceral.asksForValue)
      if (definitions.length === 0) return undefined
      const settings = officerSettings(officer)
      const clock = InstanceClock.clockOf(yield* InstanceClock.offset(db))
      const diary =
        Visceral.keepsDiary(Visceral.enabled(visceralFlags(officer, []))) && agentID !== undefined
          ? Diary.book({ store: diaryStore, agent: String(agentID), caps: Diary.capsOf(settings), recentTokens: Diary.recentTokensOf(settings, context), clock })
          : undefined
      const host: Visceral.Host = {
        now: clock,
        ...(diary === undefined ? {} : { diary }),
        evaluate: (javascript) =>
          Effect.promise((signal) => VisceralJavaScript.evaluate(javascript, offline.egressEnv(), signal, clock() - Date.now())),
        showEmotion: () => Effect.void,
        react: () => Effect.succeed("no_user_message" as const),
        touch: () => Effect.void,
        act: () => Effect.void,
      }
      return {
        recalls: (folded: SessionCompaction.Folded) => Visceral.answerFolded(folded, definitions, host),
      }
    })
    const attemptCompaction = Effect.fnUntraced(function* (
      prepared: NonNullable<Effect.Success<ReturnType<typeof prepareTurn>>>,
      compact: Harness["compaction"]["compactAfterOverflow"],
      input: SessionCompaction.Input & { readonly seat: SessionScheduler.AdmitInput },
      reason: "auto" | "manual" = "auto",
      retryStep?: number,
    ) {
      const { session } = prepared
      const summaryModel = ModelV2.Ref.make({
        providerID: ProviderV2.ID.make(String(input.model.provider)),
        id: ModelV2.ID.make(String(input.model.id)),
      })
      const onSummaryFailure = (retry: SessionCompaction.SummaryRetry) =>
        Effect.gen(function* () {
          yield* events
            .publish(SessionStatusEvent.Status, {
              sessionID: session.id,
              status: {
                type: "retry",
                attempt: retry.attempt,
                message: summaryRetryMessage(retry.failure),
                next: Date.now() + retry.retryInMs,
              },
            })
            .pipe(Effect.ignore)
          const outage = retry.failure === "provider-error" || retry.failure === "empty-answer"
          if (outage) {
            const failedAt = yield* Clock.currentTimeMillis
            ModelHealth.failed(summaryModel, failedAt)
            yield* models.providerFailed(
              summaryModel,
              failedAt,
              "outage",
              `compaction summary: ${retry.failure}`,
              ProviderRecovery.retryOptions(undefined, Math.random()),
            )
          }
          const down =
            retry.failure === "model-unavailable" ||
            (outage && !(yield* models.assignedRecovered(summaryModel).pipe(Effect.orElseSucceed(() => false))))
          if (!down) return "retry" as const
          if (retryStep === undefined) return "stop" as const
          return yield* Effect.die(retryOnReplacedModel(retryStep))
        })
      const diary = yield* compactionDiary(
        prepared.agent.id === undefined ? undefined : String(prepared.agent.id),
        prepared.agent.info,
      )
      const viscerals = yield* summaryViscerals(prepared.agent.id, prepared.agent.info, input.model.route.defaults.limits?.context)
      const compacted = yield* compact(
        {
          ...input,
          ...(diary === undefined ? {} : { diary }),
          ...(viscerals === undefined ? {} : viscerals),
          onSummaryFailure,
        },
        reason,
      )
      yield* flushDriveState(session.id)
      if (!compacted) return false
      yield* Effect.gen(function* () {
        const durableItems = yield* components.list({ sessionID: session.id, kind: "durable" })
        yield* components.put({
          sessionID: session.id,
          kind: "durable_prompt",
          value: { text: Durable.render(Durable.itemsOf(durableItems)) },
          system: true,
        })
      }).pipe(
        Effect.catch((cause) =>
          Log.event("session.compaction.memos.failed", {
            "session.id": session.id,
            error: Log.fault(cause),
          }),
        ),
      )
      yield* Effect.gen(function* () {
        if (session.parentID !== undefined || prepared.agent.info?.service === true) return
        yield* materializeCoordination(session.id, String(prepared.agent.id), yield* agents.all())
        yield* materializeTodo(session.id)
      }).pipe(
        Effect.catchCause((cause) =>
          Log.event("session.compaction.coordination.failed", {
            "session.id": session.id,
            error: Log.fault(cause),
          }),
        ),
      )
      const latest = yield* SessionHistory.latestCompaction(db, session.id)
      if (latest)
        yield* deliverNudges(
          session.id,
          String(prepared.agent.id),
          { type: "compaction", id: latest.id },
          !ShortChat.enabled(prepared.config.shortChat),
        )
      return true
    })

    const runTurnAttempt = Effect.fn("SessionRunner.runTurn")(function* (
      sessionID: SessionSchema.ID,
      harness: Harness,
      promotion: SessionInput.Delivery | undefined,
      step: number,
      recoverOverflow?: Harness["compaction"]["compactAfterOverflow"],
      overflowRecovery?: OverflowRecovery,
      timing: TurnTiming.Recorder = TurnTiming.make(),
      compactionChecked = false,
    ) {
      liveTurnTimings.set(sessionID, timing)
      const publishLiveTiming = () =>
        Effect.suspend(() =>
          events.publish(SessionStatusEvent.Status, {
            sessionID,
            status: { type: "busy", timing: timing.live() },
          }),
        ).pipe(Effect.ignore)
      const timingStart = (phase: SessionMessage.TurnPhase) =>
        Effect.sync(() => timing.start(phase)).pipe(Effect.andThen(publishLiveTiming()))
      const timingEnd = (phase: SessionMessage.TurnPhase) =>
        Effect.sync(() => timing.end(phase)).pipe(
          Effect.tap((closed) => {
            if (!closed?.completedAt) return Effect.void
            const elapsed = closed.completedAt - closed.startedAt
            if (elapsed < SLOW_STAGE_MS) return Effect.void
            const slowest = (closed.details ?? [])
              .filter((detail) => detail.completedAt !== undefined)
              .map((detail) => ({ phase: detail.phase, ms: detail.completedAt! - detail.startedAt }))
              .sort((a, b) => b.ms - a.ms)[0]
            return Log.event("session.turn.stage.slow", {
              "session.id": sessionID,
              "session.stage": phase,
              "session.stage.ms": elapsed,
              "session.stage.detail": slowest?.phase ?? "none",
              "session.stage.detail.ms": slowest?.ms ?? 0,
            })
          }),
          Effect.andThen(publishLiveTiming()),
        )
      yield* timingStart("context-load")
      const surfacePreTurnFailure = (error: unknown) =>
        Effect.gen(function* () {
          const modelRef =
            error instanceof SessionRunnerModel.ImageBatchTooLargeError ||
            error instanceof SessionRunnerModel.DevicePinError
              ? undefined
              : error !== null && typeof error === "object" && "providerID" in error && "modelID" in error
                ? String((error as { modelID: string }).modelID)
                : undefined
          const text = modelRef
            ? `⚠️ This turn couldn't run — the selected model \`${modelRef}\` is unavailable. Pick an available model in Settings, or check that its backend is running.`
            : `⚠️ This turn couldn't run — ${error instanceof Error && error.message ? error.message : "an unexpected error occurred"}.`
          yield* events.publish(SessionEvent.Synthetic, {
            sessionID,
            messageID: SessionMessage.ID.create(),
            timestamp: yield* DateTime.now,
            text,
            ...(error instanceof SessionRunnerModel.DevicePinError
              ? { repair: { type: "unpin-device" as const, device: error.deviceID } }
              : {}),
          })
        }).pipe(Effect.ignore)
      process.stderr.write(`[stage] mark:turn-start at=${Date.now()} pid=${process.pid}\n`)
      const prepared = yield* prepareTurn(sessionID, {
        promotion,
        onFailure: surfacePreTurnFailure,
        recoveryWait: {
          started: () => timingStart("model-recovery"),
          ended: () => timingEnd("model-recovery"),
        },
      })
      if (prepared === undefined) return yield* Effect.interrupt
      const {
        session,
        config,
        officer,
        agent,
        system,
        modelSession,
        model,
        ran,
        substituted,
        scheduledDevice,
        entries,
      } = prepared
      const ownSeat = turnSeat(session.id as string, scheduledDevice, config, substituted)
      harness = HarnessConfig.withOfficer(harness, {
        strict: officer.strict,
        affective: officer.affectiveDetail,
      })
      process.stderr.write(`[stage] mark:after-prepare-turn at=${Date.now()} pid=${process.pid}\n`)
      const toolFibers = yield* FiberSet.make<void, ToolOutputStore.Error>()
      let needsContinuation = false
      let policyHalted = false
      const imageBudget = (() => {
        let handed = 0
        let inFlight = 0
        return {
          reserve: () => {
            const held = handed + inFlight
            inFlight++
            return held
          },
          handed: (images: number) => {
            handed += images
          },
          release: () => {
            inFlight--
          },
        }
      })()
      let chargedTokens = 0
      const creditedPrefill = new Map<string, number>()
      const prefillCredit = (deviceKey: string): number => {
        const total = TurnTiming.prefillMsAt(timing.live(), Date.now())
        const credited = creditedPrefill.get(deviceKey) ?? 0
        if (total <= credited) return 0
        creditedPrefill.set(deviceKey, total)
        return total - credited
      }
      let currentStep = prepared.promoted > 0 ? 1 : step
      const facts =
        ran === undefined
          ? {
              ref: yield* models.ref(modelSession),
              taxonomy: yield* models.taxonomy(modelSession),
              retryAttempts: yield* models.retryAttempts(modelSession),
              capabilities: yield* models.capabilities(modelSession),
              imageLimit: yield* models.imageLimit(modelSession),
            }
          : SessionRunnerModel.perTurnFacts(ran)
      const modelGuard = SessionRunnerModel.dispatchGuard(models, facts.ref)
      const prefixGuard = SessionRunnerModel.dispatchGuard(models, ran)
      const maxProviderAttempts =
        facts.ref !== undefined && (yield* models.providerRecoveryFailures(facts.ref)) > 0
          ? 1
          : ProviderRetry.maxAttempts()
      const modelRef = facts.ref
      const roleNeedsTaxonomy = prepared.agent.info?.needsTaxonomy
      const boundTaxonomy = facts.taxonomy
      if (
        roleNeedsTaxonomy !== undefined &&
        boundTaxonomy !== undefined &&
        AgentModelFit.below({ needs: roleNeedsTaxonomy, bound: boundTaxonomy })
      ) {
        const boundName = modelRef ? String(modelRef.id) : String(model.id)
        const told = AgentModelFit.alreadyTold({
          transcript: entries.map((entry) => SessionCompaction.serializeMessage(entry.message)),
          model: boundName,
        })
        if (!told)
          yield* deliverNudges(session.id, agent.id === undefined ? undefined : String(agent.id), {
            type: "model-fit",
            id: `model-fit-${boundName}`,
            values: { MODEL_FIT: AgentModelFit.notice({ needs: roleNeedsTaxonomy, bound: boundTaxonomy, model: boundName }) },
          })
      }
      if (substituted !== undefined && ran !== undefined && config.model !== undefined) {
        const assignedRef = `${substituted.requested.providerID}/${substituted.requested.id}`
        const ranRef = `${ran.providerID}/${ran.id}`
        if (assignedRef !== ranRef) {
          const assigned = substituted.requestedName
          const ranName = ran.name
          const told = SessionRunnerModel.outageAlreadyTold(
            entries.map((entry) => entry.message),
            [assigned, assignedRef],
          )
          if (!told) {
            const notice = SessionRunnerModel.substitutionNotice({
              assigned,
              ran: ranName,
              reason: substituted.reason,
              ...(substituted.detail === undefined ? {} : { detail: substituted.detail }),
            })
            yield* deliverNudges(session.id, agent.id === undefined ? undefined : String(agent.id), {
              type: "model-substituted",
              id: `${assignedRef}->${ranRef}:${substituted.reason}`,
              values: { SUBSTITUTION: notice },
            })
            StallTaxonomy.recordFailure({
              cause: `model-outage: ${assignedRef} substituted onto ${ranRef} (${substituted.reason}${substituted.detail ? `: ${substituted.detail}` : ""})`,
              session: session.id,
              classification: "model-outage",
            })
          }
        }
      }
      const context = entries.map((entry) => entry.message)
      const discoveredTools = ToolDiscovery.discovered(context)
      const modelCapabilities = facts.capabilities
      const declaredImageLimit = facts.imageLimit
      const learnedKey = imageLimitKey(modelRef)
      const persistedImageLimit = modelRef === undefined ? undefined : yield* models.learnedImageLimit(modelRef)
      const modelImageLimit = SessionRunnerModel.resolveImageLimit({
        declared: declaredImageLimit,
        discovered: learnedKey === undefined ? undefined : discoveredImageLimits.get(learnedKey),
        persisted: persistedImageLimit,
      })
      const unreadable = unreadableTurnAttachments(context, effectiveCapabilities(modelCapabilities, modelImageLimit))
      if (unreadable.length > 0)
        yield* Log.event("session.attachment.unreadable", {
          "session.id": session.id,
          "attachment.count": unreadable.length,
          "attachment.modality": [...new Set(unreadable.map((file) => attachmentModality(file.mime) ?? "unknown"))].join(","),
        })
      process.stderr.write(`[stage] mark:after-recovery-check at=${Date.now()} pid=${process.pid}\n`)
      const operatorName = Operator.ownerName(yield* agents.get(AgentV2.OWNER_ID).pipe(Effect.orElseSucceed(() => undefined)))
      const attachmentPaths = yield* AttachmentPaths.resolve(context)
      yield* timingEnd("context-load")
      yield* timingStart("request-build")
      const isLastStep = agent.info?.steps !== undefined && currentStep >= agent.info.steps
      const promptPrefixKey = session.id
      if (promptPrefixEpoch.get(promptPrefixKey) !== system.baselineSeq) {
        promptPrefixEpoch.set(promptPrefixKey, system.baselineSeq)
        residentToolPrefix.delete(promptPrefixKey)
        residentToolPrefixBudget.delete(promptPrefixKey)
        deferredToolCatalogue.delete(promptPrefixKey)
        residentToolCatalogue.delete(promptPrefixKey)
      }
      const currentNativeBudget =
        model.route.defaults.limits?.context === undefined
          ? Infinity
          : Math.floor(model.route.defaults.limits.context * 0.2)
      const rememberedNativeBudget = residentToolBudget.get(promptPrefixKey)
      const nativeBudget = Math.min(currentNativeBudget, rememberedNativeBudget ?? Infinity)
      if (rememberedNativeBudget === undefined || nativeBudget < rememberedNativeBudget)
        residentToolBudget.set(promptPrefixKey, nativeBudget)
      const project = config.agent ? yield* WorkProjects.forOfficer(db, config.agent) : undefined
      const managesProject =
        session.parentID === undefined &&
        (config.agent === AgentV2.NOVA_ID ||
          (project?.recipe?.manager !== undefined && project.recipe.manager === config.agent))
      const editsOnly = stanceOf("surgicalEdits", config.surgicalEdits)
      const runsDesktop = agent.info?.mode === "primary"
      const repliesEndTurns = SessionCompletion.endsWithReply({
        shortChat: config.shortChat,
        sessionType: config.type,
        officer: agent.info,
      })
      const affectiveOn = !ShortChat.enabled(config.shortChat) && (config.affective ?? harness.affective?.enabled === true)
      let toolViscerals: readonly VisceralTools.ToolVisceral[] = []
      const offeredTouches = yield* TouchKinds.offered(db)
      let commandBin: string | undefined
      let listedToolViscerals: readonly VisceralTools.ToolVisceral[] = []
      const liveToolMaterialization = yield* tools.materialize(
        (name) =>
          ShortChat.offered(config.shortChat, name) &&
          (name !== ExitTool.name || !repliesEndTurns) &&
          (name !== "projects" || managesProject) &&
          (name !== "write" || !editsOnly) &&
          (name !== "computer" || runsDesktop) &&
          OfficerHarness.applyOfficerHorizon(
            ConfigToolRouting.offered(harness.toolRouting, {
              providerID: modelRef?.providerID ?? model.provider,
              modelID: modelRef?.id ?? model.id,
            }),
            config.tools,
          )(name),
        discoveredTools,
        undefined,
        Number.isFinite(nativeBudget) ? nativeBudget : undefined,
        (name, input) => {
          const definitions = [...Visceral.enabled(visceralFlags(agent.info, offeredTouches)), ...toolViscerals]
          const answer = Visceral.asToolCall(definitions, name, input, operatorName)
          if (answer === undefined) return undefined
          if ("refuse" in answer) return Effect.succeed({ ran: false, text: answer.refuse })
          return Effect.forEach([answer.run, ...(answer.then ?? [])], (call) =>
            Visceral.run(definitions, call, visceralHost).pipe(Effect.map((result) => call.source + result)),
          ).pipe(Effect.map((answered) => ({ ran: true, text: answered.join("\n") })))
        },
      )
      const frozenDefinitions = residentToolPrefix.get(promptPrefixKey)
      const frozenBudget = residentToolPrefixBudget.get(promptPrefixKey)
      const freezeStands =
        frozenDefinitions !== undefined && frozenBudget !== undefined && nativeBudget >= frozenBudget
      const stableDefinitions = freezeStands ? frozenDefinitions : [...liveToolMaterialization.definitions]
      if (!freezeStands) {
        residentToolPrefix.set(promptPrefixKey, stableDefinitions)
        residentToolPrefixBudget.set(promptPrefixKey, nativeBudget)
      }
      if (toolsAsViscerals(agent.info)) {
        const builtIn = Visceral.enabled(visceralFlags(agent.info, offeredTouches))
        const tools = VisceralTools.definitions(stableDefinitions, builtIn)
        commandBin = agent.id === undefined ? undefined : VisceralCommands.binOf(Scratch.forAgent(String(agent.id)))
        if (commandBin !== undefined) yield* Directory.ensureEffect(commandBin).pipe(Effect.ignore)
        const processPath = process.env["PATH"] ?? process.env["Path"]
        const basePath = commandBin === undefined ? processPath : VisceralCommands.pathWith(commandBin, processPath)
        const searchPath = Shell.toolchainEnv(Shell.agentDefault(), { ...process.env, PATH: basePath ?? "" })?.PATH ?? basePath ?? ""
        const commands = yield* Effect.promise(() => VisceralCommands.index(searchPath))
        const deferredTools = VisceralTools.definitions(
          liveToolMaterialization.deferred.map((source) => source.definition),
          [...builtIn, ...tools],
        )
        listedToolViscerals = tools
        toolViscerals = [
          ...tools,
          ...deferredTools,
          ...VisceralTools.commandDefinitions(commands, [...builtIn, ...tools, ...deferredTools]),
        ]
      } else {
        toolViscerals = []
        listedToolViscerals = []
      }
      const toolMaterialization = { ...liveToolMaterialization, definitions: stableDefinitions }
      const replacedPrefixTokens = Math.max(
        0,
        Token.estimateStructured(stableDefinitions) - Token.estimateStructured(liveToolMaterialization.definitions),
      )
      const catalogueNow = new Set(toolMaterialization.deferred.map((source) => source.definition.name))
      const catalogueBefore = deferredToolCatalogue.get(promptPrefixKey)
      deferredToolCatalogue.set(promptPrefixKey, catalogueNow)
      const addedTools = catalogueBefore ? [...catalogueNow].filter((name) => !catalogueBefore.has(name)) : []
      const removedTools = catalogueBefore ? [...catalogueBefore].filter((name) => !catalogueNow.has(name)) : []
      const liveResidentNames = new Set(liveToolMaterialization.definitions.map((definition) => definition.name))
      const residentBefore = residentToolCatalogue.get(promptPrefixKey)
      residentToolCatalogue.set(promptPrefixKey, liveResidentNames)
      const residentBecameAvailable = residentBefore
        ? [...liveResidentNames].filter((name) => !residentBefore.has(name))
        : []
      const residentBecameUnavailable = residentBefore
        ? [...residentBefore].filter((name) => !liveResidentNames.has(name))
        : []
      const toolCatalogueUpdate =
        addedTools.length === 0 &&
        removedTools.length === 0 &&
        residentBecameAvailable.length === 0 &&
        residentBecameUnavailable.length === 0
          ? undefined
          : SessionInput.applySteerProvenance(
              [
                "Tool catalogue update:",
                ...(addedTools.length ? [`Newly available through tool_search: ${addedTools.join(", ")}.`] : []),
                ...(removedTools.length ? [`No longer available: ${removedTools.join(", ")}.`] : []),
                ...(residentBecameUnavailable.length
                  ? [
                      `Temporarily unavailable resident tools: ${residentBecameUnavailable.join(", ")}. Calls will return the precise current refusal.`,
                    ]
                  : []),
                ...(residentBecameAvailable.length
                  ? [
                      `Resident tools enabled after this context epoch began: ${residentBecameAvailable.join(", ")}. They will enter the native schema prefix in a new chat; runtime-varying tools should use deferred discovery.`,
                    ]
                  : []),
                "This update is appended here so the immutable provider/tool prefix remains cacheable.",
              ].join("\n"),
            )
      const promptCacheKey = /^ses_[0-9a-f]{64}$/.test(session.id) ? session.id.slice(4) : session.id
      const calmTemperature = harness.affective?.temperature ?? model.route.defaults.generation?.temperature
      const feltTemperature = (state: Emotion.State) =>
        Emotion.temperature(state, {
          ...(calmTemperature === undefined ? {} : { calm: calmTemperature }),
          toolsPresent: (toolMaterialization?.definitions.length ?? 0) > 0,
        })
      const affectFace = AffectRun.on(agent.info)
        ? AffectFace.faceOf(AffectEngine.felt(yield* AffectStore.peek(db, session.id)))
        : undefined
      const affectiveGeneration = affectiveOn
        ? { temperature: feltTemperature(Emotion.byId(affectFace ?? latestFelt(context) ?? Emotion.NEUTRAL) ?? Emotion.neutral) }
        : undefined
      const unfilledToolSection = VisceralTools.promptSection(
        [...listedToolViscerals, ...toolViscerals.filter(VisceralTools.isCommandVisceral)],
        commandBin,
      )
      const toolVisceralSection =
        unfilledToolSection === undefined ? undefined : Template.fill(unfilledToolSection, { OPERATOR_NAME: operatorName })
      const systemText =
        toolVisceralSection === undefined
          ? system.baseline
          : system.baseline.length > 0
            ? `${system.baseline}\n\n${toolVisceralSection}`
            : toolVisceralSection
      const systemParts = systemText.length > 0 ? [SystemPart.make(systemText)] : []
      const promptTokens = Token.estimate(systemText)
      yield* Log.event("session.prompt.blocks", {
        "session.id": session.id,
        "prompt.tokens": promptTokens,
        "prompt.chars": systemText.length,
        "prompt.blocks": systemParts.length,
        "prompt.largest": systemParts.length === 0 ? "none" : "system",
        "prompt.largest.tokens": systemParts.length === 0 ? 0 : promptTokens,
      })
      if (agent.id !== undefined) MessengerSensing.record(String(agent.id), visceralFlags(agent.info, []).messenger === true)
      const sensed = sensedFor(agent.info)
      const outcomeWords = Visceral.wordsOf(agent.info?.outcomeWords)
      const feels = AgentV2.kindOf(agent.info) === "agent" && !ShortChat.enabled(config.shortChat)
      const conversationMessages = toLLMMessages(
        context,
        model,
        modelCapabilities,
        modelImageLimit,
        ShortChat.enabled(config.shortChat) ? "chat" : "agent",
        sensed,
        outcomeWords,
      )
      const providerMessages = HarnessVoice.messagesSpokenTo(
        model.compatibility?.namedSpeakers === true && officerSettings(agent.info).visceralMode === true
          ? NamedSpeakers.name(conversationMessages, {
              user: operatorName,
              agent: agent.info?.name ?? String(agent.id),
            })
          : conversationMessages,
        operatorName,
      )
      const freshImages = freshImageCount(conversationMessages)
      if (modelImageLimit !== undefined && freshImages > modelImageLimit) {
        const refusal = new SessionRunnerModel.ImageBatchTooLargeError({
          providerID: ProviderV2.ID.make(String(model.provider)),
          modelID: ModelV2.ID.make(String(model.id)),
          count: freshImages,
          limit: modelImageLimit,
        })
        yield* surfacePreTurnFailure(refusal)
        return yield* refusal
      }
      const visceralDefinitions = [...Visceral.enabled(visceralFlags(agent.info, offeredTouches)), ...toolViscerals]
      const affectOn = visceralDefinitions.length > 0 && AffectRun.on(agent.info)
      const feelsTouch = Visceral.senses(visceralDefinitions) || affectOn || toolViscerals.length > 0
      const touchInThought =
        feelsTouch &&
        Visceral.feelsInThought({
          closable: CloseThinking.closableProtocol(model.route.protocol),
          arrival: Touch.arrivalOf((agent.info as { readonly touchArrival?: unknown } | undefined)?.touchArrival),
        })
      const affectLive =
        affectOn && !isLastStep
          ? yield* AffectRun.begin(db, {
              sessionID: session.id,
              sensitivity: (agent.info as { readonly sensitivity?: unknown } | undefined)?.sensitivity,
              codec: (agent.info as { readonly emotionVoice?: unknown } | undefined)?.emotionVoice,
              cue: (() => {
                const last = context.findLast((message) => message.type === "user")
                return last?.type === "user" ? last.text : undefined
              })(),
            })
          : undefined
      const introspection =
        affectLive !== undefined && (agent.info as { readonly introspection?: unknown } | undefined)?.introspection === true
          ? { chunker: new AffectIntrospect.Chunker(), failed: { reported: false } }
          : undefined
      const perplexitySettings = Perplexity.settingsOf(agent.info)
      const geneStatisticsOn = GeneStatistics.on(agent.info)
      const tokenScoreBody =
        geneStatisticsOn || perplexitySettings.measured
          ? { ...(geneStatisticsOn ? GeneStatistics.REQUEST_BODY : {}), ...(perplexitySettings.measured ? Perplexity.REQUEST_BODY : {}) }
          : undefined
      const tokenModelKey = `${String(model.provider)}/${String(model.id)}`
      yield* flushTokenScores(session.id)
      if (tokenScoreBody !== undefined && context.at(-1)?.type === "user")
        for (const notice of tokenNoticesDue(session.id, tokenModelKey, `${String(model.id)} at ${String(model.provider)}`, {
          perplexity: perplexitySettings.measured,
          genes: geneStatisticsOn,
        }))
          yield* events
            .publish(SessionEvent.Synthetic, {
              sessionID: session.id,
              messageID: SessionMessage.ID.create(),
              timestamp: yield* DateTime.now,
              text: notice,
            })
            .pipe(Effect.ignore)
      const perplexed =
        feels && !isLastStep && Perplexity.on(perplexitySettings)
          ? yield* perplexitySensation({ sessionID: session.id, model, context, settings: perplexitySettings })
          : undefined
      const feltOutOfBand =
        feels && !isLastStep
          ? [
              ...FeltTime.sensed(context, Date.now(), FeltTime.settingsOf(agent.info), SessionNotice.isFelt),
              ...(yield* Senses.take(db, session.id)),
              ...(perplexed === undefined ? [] : [perplexed]),
            ]
          : []
      const feltText = Visceral.feltReport(feltOutOfBand)
      const feltID = feltText === "" ? undefined : `${SessionNotice.FELT_PREFIX}${ascending()}`
      if (feltID !== undefined)
        yield* events
          .publish(SessionEvent.Synthetic, {
            sessionID: session.id,
            messageID: SessionMessage.ID.make(feltID),
            timestamp: yield* DateTime.now,
            text: feltText,
          })
          .pipe(Effect.ignore)
      const feltNow = feltID === undefined ? [] : feltMessages(feltID, feltText)
      const diaryAgent =
        Visceral.keepsDiary(visceralDefinitions) && agent.id !== undefined ? String(agent.id) : undefined
      const ordinaryRequest = LLM.request({
        model,
        system: systemParts,
        messages: [
          ...ContextEditor.compose({
          system: systemParts,
          history: providerMessages,
          currentTurn: ShortChat.enabled(config.shortChat)
            ? {}
            : {
                toolCatalogueUpdate:
                  toolCatalogueUpdate === undefined ? undefined : Message.user(toolCatalogueUpdate),
                maxSteps: isLastStep ? Message.assistant(MAX_STEPS_PROMPT) : undefined,
              },
          }).messages,
          ...feltNow,
        ],
        tools: TemplateRequest.filledTools(
          VisionCopy.forCapabilities(
            (toolMaterialization?.definitions ?? []).filter(
              (definition) => !toolViscerals.some((visceral) => visceral.tool === definition.name),
            ),
            modelCapabilities?.input,
          ),
          { OPERATOR_NAME: operatorName },
        ),
        callableTools: isLastStep || toolViscerals.length > 0 ? [] : [...discoveredTools],
        toolChoice: isLastStep ? "none" : undefined,
        ...(affectiveGeneration === undefined ? {} : { generation: affectiveGeneration }),
        ...(tokenScoreBody === undefined ? {} : { http: { body: tokenScoreBody } }),
      })
      const baseRequest =
        config.reasoningBudget === 0
          ? ProviderDispatch.withoutHostedReasoning(ordinaryRequest)
          : ProviderDispatch.withHostedReasoning(ordinaryRequest)
      const attemptModelRef = {
        id: ModelV2.ID.make(model.id),
        providerID: ProviderV2.ID.make(model.provider),
        ...(modelSession.model?.variant === undefined ? {} : { variant: modelSession.model.variant }),
      }
      const catalogModelRef: ModelV2.Ref =
        modelRef === undefined
          ? attemptModelRef
          : {
              providerID: modelRef.providerID,
              id: modelRef.id,
              ...(attemptModelRef.variant === undefined ? {} : { variant: attemptModelRef.variant }),
            }
      const thinkingBudget = ReasoningBudget.resolve(config.reasoningBudget, model.route.defaults.limits?.thinkingBudget)
      const budgetEnforced =
        stanceOf("thinkingBudget", config.thinkingBudget) &&
        (config.reasoningBudget !== undefined || !ShortChat.enabled(config.shortChat))
      const budgetApplies = budgetEnforced && (!isLastStep || thinkingBudget === 0)
      const openingRequest = ProviderDispatch.openingRequest({
        request: baseRequest,
        enabled: budgetApplies,
        budget: thinkingBudget,
      })
      const promptScopeBase = {
        sessionID: session.id,
        contextEpoch: system.baselineSeq,
        providerID: attemptModelRef.providerID,
        modelID: attemptModelRef.id,
        ...(attemptModelRef.variant === undefined ? {} : { variant: attemptModelRef.variant }),
        serverKey: PromptEstimate.serverKey(model.route.endpoint?.baseURL, scheduledDevice.key),
        routeID: model.route.id,
        protocolID: model.route.protocol,
        controllerKey:
          budgetApplies && thinkingBudget !== undefined ? `reasoning-budget:${thinkingBudget}` : "plain",
      }
      const routeProfileScope: ModelRouteProfileStore.Scope = {
        providerID: attemptModelRef.providerID,
        wireModelID: attemptModelRef.id,
        serverKey: promptScopeBase.serverKey,
        routeID: promptScopeBase.routeID,
        protocolID: promptScopeBase.protocolID,
      }
      const routeProfile = yield* routeProfiles
        .resolve(routeProfileScope, { safeDefault: { imagePatchPixels: Token.DEFAULT_IMAGE_PATCH_PIXELS } })
        .pipe(
          Effect.orElseSucceed(() => ({
            promptFactor: 1,
            promptResidualRatios: [],
            firstEventMs: [],
            imagePatchPixels: Token.DEFAULT_IMAGE_PATCH_PIXELS,
            prefixCacheRetentionTokens: undefined,
            servedBy: undefined,
          })),
        )
      const promptScope: PromptEstimate.Scope = {
        ...promptScopeBase,
        ...(routeProfile.servedBy === undefined ? {} : { servedBy: routeProfile.servedBy }),
      }
      const promptEstimate = PromptEstimate.resolve({
        request: openingRequest,
        messages: entries.map((entry) => entry.message),
        scope: promptScope,
        calibrationFactor: routeProfile.promptFactor,
        anchoredResidualRatios: routeProfile.promptResidualRatios,
        imagePatchPixels: routeProfile.imagePatchPixels,
      })
      yield* timingEnd("request-build")
      yield* timingStart("context-fit")
      const prepareInput = {
        request: openingRequest,
        promptCacheKey,
        contextSize: model.route.defaults.limits?.context,
        prefixCacheRetentionTokens: routeProfile.prefixCacheRetentionTokens,
        profile: ContextBudget.enabled(harness.context, config.contextBudget)
          ? ContextBudget.resolve(harness.context, config.type)
          : undefined,
        promptCorrectionTokens: promptEstimate.correctionTokens,
        promptMarginTokens: promptEstimate.marginTokens,
        imagePatchPixels: routeProfile.imagePatchPixels,
        minimumResponseReserveTokens: harness.compaction.settings.buffer,
      } satisfies ProviderDispatch.PrepareInput
      const scratchFolder = prepared.agent.id ? Scratch.forAgent(String(prepared.agent.id)) : undefined
      const preparedDispatch = ProviderDispatch.prepare(prepareInput)
      yield* timingEnd("context-fit")
      let compacted = false
      if (!compactionChecked) {
        yield* timingStart("compaction")
        const rememberedPrefix = prefixForModel(sessionPrefixes.get(session.id), model)
        const cachedRequest =
          rememberedPrefix === undefined ? undefined : extendPrefix(rememberedPrefix, yield* getContext(session.id))
        compacted = yield* attemptCompaction(
          prepared,
          harness.compaction.compactIfNeeded,
          {
          sessionID: session.id,
          scratchFolder,
          entries,
          model,
          guard: modelGuard,
          request: cachedRequest ?? preparedDispatch.request,
          fixedPromptTokens: PromptEstimate.whole(
            { ...(cachedRequest ?? preparedDispatch.request), messages: [] },
            routeProfile.imagePatchPixels,
          ),
          replacedPrefixTokens,
          promptEstimate,
          imagePatchPixels: routeProfile.imagePatchPixels,
          prefixCacheRetentionTokens: routeProfile.prefixCacheRetentionTokens,
          seat: ownSeat,
          },
          "auto",
          currentStep,
        )
      }
      if (compacted) yield* timingEnd("compaction")
      // The phase is started unconditionally now (see the call site), so it must be withdrawn
      // unconditionally too — a started phase that never ends is a receipt that hangs.
      else yield* Effect.sync(() => timing.discard("compaction")).pipe(Effect.andThen(publishLiveTiming()))
      if (compacted) return yield* Effect.die(continueAfterCompaction(currentStep))
      const packed = preparedDispatch.packed
      let request = preparedDispatch.request
      const resolveOutbound = (candidate: ProviderDispatch.PrepareInput["request"]) =>
        PromptEstimate.resolve({
          request: candidate,
          messages: entries.map((entry) => entry.message),
          scope: promptScope,
          calibrationFactor: routeProfile.promptFactor,
          anchoredResidualRatios: routeProfile.promptResidualRatios,
          imagePatchPixels: routeProfile.imagePatchPixels,
        })
      const outbound = resolveOutbound(request)
      const outboundPromptTokens = outbound.estimatedTokens
      const declaredOutputTokens = request.generation?.maxTokens ?? model.route.defaults.limits?.output ?? 0
      const replyReserveTokens = PromptEstimate.replyReserve({
        contextTokens: packed.contextSize,
        promptTokens: outboundPromptTokens,
        marginTokens: outbound.marginTokens,
        declaredOutputTokens,
      })
      if (replyReserveTokens > 0 && replyReserveTokens !== declaredOutputTokens) {
        request = LLM.request({
          ...LLM.requestInput(request),
          generation: { ...request.generation, maxTokens: replyReserveTokens },
        })
      }
      const requestedOutputTokens = request.generation?.maxTokens ?? 0
      const dispatchCeiling = PromptEstimate.dispatchCeiling(packed.contextSize, requestedOutputTokens)
      let ceilingRefusal: LLMError | undefined
      if (dispatchCeiling > 0 && outboundPromptTokens > dispatchCeiling) {
        yield* Log.event("session.context.ceiling.exceeded", {
          "session.id": session.id,
          "session.prompt.tokens": outboundPromptTokens,
          "session.prompt.ceiling": dispatchCeiling,
          "session.prompt.overrun": outboundPromptTokens - dispatchCeiling,
          "session.context.size": preparedDispatch.packed.contextSize,
        })
        ceilingRefusal = new LLMError({
          module: "SessionRunner",
          method: "dispatch",
          reason: new InvalidRequestReason({
            message:
              `This chat is too large to send: about ${outboundPromptTokens} tokens against this model's ` +
              `${dispatchCeiling}-token prompt limit. NovaClaw summarizes the conversation and continues.`,
            classification: "context-overflow",
          }),
        })
      }
      const prefixCacheObservation =
        prepared.ran?.prefixCache?.enabled === true
          ? yield* ModelPrefixCache.observe(db, {
              model: `${prepared.ran.providerID}/${prepared.ran.id}`,
              prompt: ModelPrefixCache.serialize(request),
              promptTokens: outboundPromptTokens,
              ttlMinutes: prepared.ran.prefixCache.ttlMinutes,
            }).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
          : undefined
      const retryAuthorization =
        overflowRecovery === undefined
          ? undefined
          : OverflowRecoveryPolicy.authorizeRetry({
              plan: overflowRecovery.plan,
              compressedPromptTokens: outboundPromptTokens,
              failedRoute: overflowRecovery.failedRoute,
              retryRoute: routeProfileScope,
            })
      yield* Log.event("session.request.footprint", {
        "session.id": session.id,
        ...RequestFootprint.attributes(
          RequestFootprint.measure({ system: request.system, messages: request.messages, tools: request.tools }),
        ),
      })
      if (scratchFolder !== undefined) {
        const capturedText = yield* llm.prepare(request).pipe(
          Effect.map((prepared) => prepared.bodyText),
          Effect.catchCause(() => Effect.succeed(undefined)),
        )
        if (capturedText !== undefined)
          yield* Effect.promise(() =>
            PromptCapture.capture({ scratchFolder, sessionID: session.id, text: capturedText }),
          )
      }
      const startSnapshot = ShortChat.enabled(config.shortChat)
        ? undefined
        : yield* Effect.gen(function* () {
            yield* timingStart("snapshot-before")
            const captured = yield* snapshots.capture({ timing: { start: timing.detailStart, end: timing.detailEnd } })
            yield* timingEnd("snapshot-before")
            return captured
          })
      const deliveredFileSizes = new Map<string, number>()
      const fileKey = (filePath: string) =>
        process.platform === "win32" ? path.normalize(filePath).toLowerCase() : path.normalize(filePath)
      yield* timingStart("provider-setup")
      const prefillBoundMs = ProviderStreamLiveness.prefillBoundForPrompt(
        DeviceRegistry.prefillTimeoutMsFor(
          scheduledDevice,
          ModelRouteProfileStore.prefillBoundMs(routeProfile.firstEventMs, harness.providerPrefillTimeoutMs),
        ),
        outboundPromptTokens,
      )
      const assistantMessageID = SessionMessage.ID.create()
      const stepTokens = TokenTrace.collector(contextReadThrough.get(session.id) ?? 0)
      if (tokenScoreBody === undefined) tokenCollectors.delete(session.id)
      else tokenCollectors.set(session.id, { messageID: assistantMessageID, collector: stepTokens })
      const settleTokenScores = (usage: { readonly outputTokens?: number | undefined } | undefined) =>
        Effect.gen(function* () {
          if (tokenScoreBody === undefined) return
          const drained = stepTokens.drain()
          contextReadThrough.set(session.id, stepTokens.readThrough())
          for (const each of drained)
            yield* TokenTrace.record(db, {
              sessionID: session.id,
              messageID: assistantMessageID,
              channel: each.channel,
              scores: each.scores,
            })
          if ((usage?.outputTokens ?? 0) === 0) return
          if (stepTokens.generatedTokens() === 0) tokenScoresMissing.set(session.id, tokenModelKey)
          else tokenScoresMissing.delete(session.id)
          if (!geneStatisticsOn || stepTokens.generatedTokens() === 0) return
          if (GeneStatistics.reported(drained.map((each) => each.scores))) geneSharesMissing.delete(session.id)
          else if (drained.length > 0) geneSharesMissing.set(session.id, tokenModelKey)
        })
      const publisher = createLLMEventPublisher(events, {
        sessionID: session.id,
        assistantMessageID,
        agent: agent.id,
        model: catalogModelRef,
        snapshot: startSnapshot,
        prefixCache: prefixCacheObservation,
        contextWindow: packed.contextSize,
        contextEstimate: packed.estimatedTokens,
        executionBoundary: SessionExecutionAttempt.advanceCurrent,
        providerToolProtocol: SessionExecutionAttempt.providerToolProtocolCurrent,
        toolSideEffects: toolMaterialization?.sideEffects,
        toolDispatched: SessionExecutionAttempt.toolDispatchedCurrent,
        toolSettled: SessionExecutionAttempt.toolSettledCurrent,
        onFirstOutput: () =>
          Effect.gen(function* () {
            const attemptFirstEventMs = timing.firstToken()
            if (attemptFirstEventMs !== undefined) {
              process.stderr.write(
                `[stage] mark:provider-first-event at=${Date.now()} pid=${process.pid} session=${session.id} attemptMs=${attemptFirstEventMs}\n`,
              )
              if (attemptFirstEventMs >= ModelRouteProfileStore.slowFirstEventThresholdMs(prefillBoundMs))
                StallTaxonomy.recordFailure({
                  cause:
                    `${providerRecovery.model.providerID}/${providerRecovery.model.id} produced no reply for ` +
                    `${attemptFirstEventMs} ms before its first token`,
                  session: session.id,
                  classification: "provider-first-event-slow",
                })
              yield* routeProfiles.observeFirstEvent(routeProfileScope, attemptFirstEventMs).pipe(Effect.ignore)
            }
            yield* publishLiveTiming()
          }),
      })
      const withPublication = Semaphore.makeUnsafe(1).withPermit
      const publish = (event: LLMEvent, outputPaths: ReadonlyArray<string> = []) => {
        const startedAt = Date.now()
        return withPublication(publisher.publish(event, outputPaths)).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              const took = Date.now() - startedAt
              if (took > 5000)
                process.stderr.write(
                  `[stage] mark:publish-slow at=${Date.now()} pid=${process.pid} session=${session.id} tookMs=${took} type=${event.type}\n`,
                )
            }),
          ),
        )
      }
      const spokenFelt: Emotion.SentenceEmotion[] = []
      const emotionPace: ReasoningBudget.Pace | undefined =
        affectiveGeneration === undefined || affectFace !== undefined
          ? undefined
          : {
              temperature: affectiveGeneration.temperature,
              read: (heard) =>
                Effect.gen(function* () {
                  const answer = yield* ShortAnswer.complete({
                    request: LLM.request({
                      model,
                      messages: [Message.user(Emotion.feltPrompt(heard.channel, heard.sentences))],
                      tools: [],
                      generation: { maxTokens: EMOTION_MAX_TOKENS, temperature: 0 },
                    }),
                    liveness: HarnessConfig.providerLivenessOf(harness),
                    guard: modelGuard,
                    llm,
                    reasoningBudget: 0,
                  })
                  const read = Emotion.readSentences(answer, heard.sentences)
                  const last = Emotion.lastFelt(read, heard.sentences)
                  yield* Log.event("session.emotion.read", {
                    "session.id": session.id,
                    "session.emotion": last,
                    "session.emotion.sentences": read.map((sentence) => sentence.emotion).join(","),
                    "session.emotion.prefix": heard.channel,
                  })
                  if (heard.channel === "speaking") spokenFelt.push(...read)
                  const messageID = yield* publisher.startAssistant()
                  rememberPaced(messageID)
                  yield* events.publish(SessionEvent.EmotionRead, {
                    sessionID: session.id,
                    messageID,
                    timestamp: yield* DateTime.now,
                    emotion: last,
                    ...(spokenFelt.length === 0 ? {} : { sentences: [...spokenFelt] }),
                  })
                  return feltTemperature(Emotion.byId(last) ?? Emotion.neutral)
                }).pipe(Effect.catchCause(() => Effect.succeed(undefined))),
            }
      const senseInbox = feelsTouch ? Senses.inbox(db, session.id) : undefined
      const visceralContinues =
        visceralDefinitions.length > 0 && CloseThinking.closable(request)
          ? yield* ContinuationProbe.continues({ llm, model })
          : false
      if (senseInbox !== undefined) yield* senseInbox.notice
      const clock = InstanceClock.clockOf(yield* InstanceClock.offset(db))
      const diaryBook =
        diaryAgent === undefined
          ? undefined
          : Diary.book({
              store: diaryStore,
              agent: diaryAgent,
              caps: Diary.capsOf(officerSettings(agent.info)),
              recentTokens: Diary.recentTokensOf(officerSettings(agent.info), model.route.defaults.limits?.context),
              clock,
            })
      const reminderBook =
        agent.id === undefined || visceralFlags(agent.info, []).reminders !== true
          ? undefined
          : Reminder.book({ db, agent: String(agent.id), sessionID: session.id, clock })
      const answeredThisStep: string[] = []
      const visceralHost: Visceral.Host = {
        ...(diaryBook === undefined ? {} : { diary: diaryBook }),
        held: () =>
          store.context(session.id).pipe(
            Effect.map((messages) => {
              const from = messages.findLastIndex((message) => message.type === "compaction")
              return messages.slice(Math.max(0, from)).map((message) =>
                message.type === "compaction" ? `${message.summary}\n${message.recent}` : SessionCompaction.serializeMessage(message, true),
              )
            }),
            Effect.catchCause(() => Effect.succeed([] as string[])),
            Effect.map((texts) => Visceral.heldIn([...texts, ...answeredThisStep].join("\n"))),
          ),
        ...(reminderBook === undefined ? {} : { reminders: reminderBook }),
        now: clock,
        message: (platform, contact, text) => {
          const gateway = MessengerGatewayHandle.get()
          if (gateway === undefined || agent.id === undefined) return Effect.succeed(Visceral.failed("no messenger is connected"))
          return gateway
            .messageContact({ agentID: String(agent.id), platform, contact, text })
            .pipe(Effect.map((outcome): Visceral.Result => (outcome.kind === "done" ? Visceral.SUCCESS : Visceral.failed(outcome.reason))))
        },
        history: (platform, contact) => {
          const gateway = MessengerGatewayHandle.get()
          if (gateway === undefined || agent.id === undefined) return Effect.succeed({ failed: "no messenger is connected" })
          return gateway
            .contactHistory({ agentID: String(agent.id), platform, contact, limit: Visceral.HISTORY_LINES })
            .pipe(
              Effect.map((outcome): Visceral.HistoryAnswer =>
                outcome.kind === "refused"
                  ? { failed: outcome.reason }
                  : {
                      lines: outcome.lines.map((line) => ({
                        at: line.at,
                        author: line.direction === "out" ? undefined : line.author,
                        text: line.text,
                      })),
                    },
              ),
            )
        },
        block: (platform, contact) => {
          const gateway = MessengerGatewayHandle.get()
          if (gateway === undefined || agent.id === undefined) return Effect.succeed(Visceral.failed("no messenger is connected"))
          return gateway
            .blockContact({ agentID: String(agent.id), platform, contact })
            .pipe(Effect.map((outcome): Visceral.Result => (outcome.kind === "done" ? Visceral.SUCCESS : Visceral.failed(outcome.reason))))
        },
        sound: (file) =>
          Effect.gen(function* () {
            const found = yield* Effect.try({
              try: () => VisceralSoundFile.find(file, location.directory),
              catch: (error) => error,
            }).pipe(Effect.catch((error) => Effect.succeed({ problem: `the sound could not be read: ${error instanceof Error ? error.message : String(error)}` })))
            if ("problem" in found) return Visceral.failed(found.problem)
            const messageID = yield* publisher.startAssistant()
            yield* events.publish(SessionEvent.Sounded, {
              sessionID: session.id,
              messageID,
              timestamp: yield* DateTime.now,
              sound: { path: found.path, name: found.name },
              autoplay: officerSettings(agent.info).soundAutoplay !== false,
            })
            return Visceral.SUCCESS
          }).pipe(Effect.orDie),
        blockOperator: (minutes) =>
          Effect.sync((): Visceral.Result => {
            if (agent.id === undefined) return Visceral.failed("not available here")
            OperatorBlock.block(String(agent.id), minutes, Date.now())
            return Visceral.SUCCESS
          }),
        words: outcomeWords,
        emotionSynonyms: Emotion.synonymsOf((agent.info as { readonly emotionSynonyms?: unknown } | undefined)?.emotionSynonyms),
        showEmotion: (state) =>
          Effect.gen(function* () {
            const messageID = yield* publisher.startAssistant()
            rememberPaced(messageID)
            rememberDeclared(messageID, state.id)
            yield* events.publish(SessionEvent.EmotionRead, {
              sessionID: session.id,
              messageID,
              timestamp: yield* DateTime.now,
              emotion: state.id,
            })
          }).pipe(Effect.orDie),
        react: (emoji) =>
          Effect.gen(function* () {
            const messages = yield* store.context(session.id)
            const target = messages.findLast((message) => message.type === "user" && !isSteerText(message.text))
            if (target === undefined || target.type !== "user") return "no_user_message" as const
            const mine = (target.reactions ?? []).find((item) => item.by === "agent")
            if (emoji !== undefined && mine?.emoji === emoji) return "already_reacted" as const
            const others: Reaction.Entry[] = (target.reactions ?? []).filter((item) => item.by !== "agent")
            yield* events.publish(SessionEvent.Reacted, {
              sessionID: session.id,
              messageID: target.id,
              timestamp: yield* DateTime.now,
              reactions: emoji === undefined ? others : [...others, { emoji, by: "agent" as const }],
            })
            return emoji === undefined ? ("reaction_removed" as const) : ("reacted" as const)
          }).pipe(Effect.orDie),
        evaluate: (javascript) =>
          Effect.promise((signal) => VisceralJavaScript.evaluate(javascript, offline.egressEnv(), signal, clock() - Date.now())),
        touch: (kind, manner) =>
          events
            .publish(SessionVisceral.Event.Touched, {
              sessionID: session.id,
              touch: kind.id,
              emoji: kind.emoji,
              ...(kind.image === undefined ? {} : { image: kind.image }),
              label: kind.label,
              given: kind.given,
              manner,
              at: Date.now(),
            })
            .pipe(Effect.asVoid, Effect.orDie),
        act: (verb, target) =>
          events
            .publish(SessionVisceral.Event.Acted, { sessionID: session.id, verb, target, at: Date.now() })
            .pipe(Effect.asVoid, Effect.orDie),
      }
      let openCall: VisceralScan.Open | undefined
      let shownCallAt: number | undefined
      const WRITING_REPORT_MS = 1_000
      const reportWriting = Effect.suspend(() => {
        const open = openCall
        const now = Date.now()
        if (open === undefined) {
          if (shownCallAt === undefined) return Effect.void
          shownCallAt = undefined
          return events.publish(SessionStatusEvent.Status, { sessionID: session.id, status: { type: "busy", timing: timing.live() } })
        }
        if (shownCallAt !== undefined && now - shownCallAt < WRITING_REPORT_MS) return Effect.void
        shownCallAt = now
        return events.publish(SessionStatusEvent.Status, {
          sessionID: session.id,
          status: {
            type: "busy",
            timing: timing.live(),
            writing: { name: open.name, ...(open.target === undefined ? {} : { target: open.target }), chars: open.chars },
          },
        })
      }).pipe(Effect.ignore)
      const viscera: ReasoningBudget.Viscera | undefined =
        visceralDefinitions.length === 0
          ? undefined
          : {
              arity: Visceral.arityOf(visceralDefinitions),
              words: outcomeWords,
              writing: (open) => {
                openCall = open
              },
              run: (call, channel) =>
                Effect.suspend(() => {
                  const repeated = sameAct(session.id, call.source, Date.now())
                  if (repeated !== undefined) return Effect.succeed(repeated)
                  const nativeOnly =
                    !visceralDefinitions.some((definition) => definition.name === call.name) &&
                    stableDefinitions.some((tool) => tool.name === call.name)
                  const ran = nativeOnly
                    ? Effect.succeed(Visceral.render(Visceral.failed(Visceral.toolNotVisceral(call.name)), undefined, outcomeWords))
                    : Restraint.ACTING_VISCERALS.has(call.name)
                    ? Restraint.of(db, session.id).pipe(
                        Effect.flatMap((restraint) =>
                          restraint.held
                            ? Effect.succeed(Visceral.render(Visceral.failed(Restraint.heldRefusal(call.name)), undefined, outcomeWords))
                            : Visceral.run(visceralDefinitions, call, visceralHost),
                        ),
                      )
                    : Visceral.run(visceralDefinitions, call, visceralHost)
                  return ran.pipe(
                    Effect.tap((result) =>
                      Effect.sync(() => {
                        answeredThisStep.push(call.source + result)
                        rememberAct(session.id, call.source, result, Date.now())
                      }).pipe(
                        Effect.andThen(
                          Log.event("session.visceral.ran", {
                            "session.id": session.id,
                            "session.visceral": call.name,
                            "session.visceral.channel": channel,
                            "session.visceral.result": result.slice(0, 80),
                          }),
                        ),
                      ),
                    ),
                  )
                }),
              sensed: () => touchInThought && (senseInbox?.sensed() ?? false),
              feel: senseInbox?.feel ?? Effect.succeed([]),
              continues: visceralContinues,
              acknowledged: (call) => !visceralContinues && Visceral.acknowledges(visceralDefinitions, call),
              confirms: (call) => Visceral.confirms(visceralDefinitions, call),
              awaited: (call) =>
                !Visceral.acknowledges(visceralDefinitions, call) || Visceral.confirms(visceralDefinitions, call),
              handsOff: (call) =>
                !Visceral.acknowledges(visceralDefinitions, call) &&
                !Visceral.confirms(visceralDefinitions, call) &&
                Visceral.handsOver(visceralDefinitions, call),
              defers: (call) => Visceral.defers(visceralDefinitions, call),
              handsOffThought: (call) => Visceral.handsOver(visceralDefinitions, call),
              felt: feltOutOfBand.filter((sensed) => sensed.source !== Visceral.REMINDER_SOURCE).map((sensed) => sensed.text),
              ...(toolViscerals.length === 0
                ? {}
                : {
                    transcribe: (markup: string) => VisceralTools.transcribe(toolViscerals, markup),
                    opens: (name: string) => VisceralTools.opening(toolViscerals, name),
                    mustAct: !repliesEndTurns,
                  }),
              native: (call) => {
                const mapped = VisceralTools.native(toolViscerals, call)
                return mapped === undefined || "problem" in mapped ? undefined : mapped
              },
            }
      let overflowFailure: ProviderErrorEvent | undefined
      let mediaLimitFailureEvent: ProviderErrorEvent | undefined
      let brokenResponse = false
      let emptyResponse = false
      let handledResponseFailure = false
      let providerPromptAnchor: SessionMessage.PromptAnchor | undefined
      const providerActivity = ProviderStreamLiveness.pulse()
      const plan =
        ceilingRefusal !== undefined
          ? ProviderDispatch.refuse(Stream.fail(ceilingRefusal))
          : retryAuthorization?.action === "stop"
            ? ProviderDispatch.refuse(Stream.succeed(overflowRecovery!.failure))
            : ProviderDispatch.generate({
                llm,
                request,
                preparedOpening: request,
                enabled: budgetApplies,
                budget: thinkingBudget,
                ...(emotionPace === undefined ? {} : { pace: emotionPace }),
                ...(viscera === undefined ? {} : { viscera }),
                firstResponseMs: prefillBoundMs,
                onProgress: (event) => {
                  if (tokenScoreBody !== undefined) stepTokens.observe(event)
                  return providerActivity
                    .advance(ProviderStreamLiveness.generatedChars(event))
                    .pipe(Effect.andThen(reportWriting))
                },
                onProviderStep: ({ request: providerRequest, usage, providerMetadata, anchorable }) => {
                  const estimatedPrompt = PromptEstimate.whole(providerRequest, routeProfile.imagePatchPixels)
                  const reportedPrompt = PromptEstimate.reportedPromptTokens(usage)
                  const servedBy = ProviderCapability.servingIdentityOf(providerMetadata)
                  const observationScope: PromptEstimate.Scope = {
                    ...promptScope,
                    ...(servedBy === undefined ? {} : { servedBy }),
                  }
                  const providerEstimate = PromptEstimate.resolve({
                    request: providerRequest,
                    messages: entries.map((entry) => entry.message),
                    scope: observationScope,
                    calibrationFactor: routeProfile.promptFactor,
                    anchoredResidualRatios: routeProfile.promptResidualRatios,
                    imagePatchPixels: routeProfile.imagePatchPixels,
                  })
                  const anchoredEstimatedPrompt =
                    anchorable && providerEstimate.confidence !== "whole" ? providerEstimate.estimatedTokens : undefined
                  if (anchorable) {
                    const observed = PromptEstimate.observe({
                      request: providerRequest,
                      usage,
                      scope: observationScope,
                      imagePatchPixels: routeProfile.imagePatchPixels,
                    })
                    if (observed !== undefined) providerPromptAnchor = observed
                  }
                  const comparable = reportedPrompt !== undefined && estimatedPrompt > 0
                  const remember = comparable
                    ? routeProfiles
                        .observe(
                          routeProfileScope,
                          {
                            estimatedTokens: estimatedPrompt,
                            reportedTokens: reportedPrompt!,
                            ...(anchoredEstimatedPrompt === undefined
                              ? {}
                              : { anchoredEstimatedTokens: anchoredEstimatedPrompt }),
                          },
                          servedBy,
                        )
                        .pipe(Effect.ignore)
                    : Effect.void
                  return settleTokenScores(usage).pipe(
                    Effect.andThen(remember),
                    Effect.andThen(
                      Log.event("session.context.estimate.drift", {
                        "session.id": session.id,
                        "provider.id": attemptModelRef.providerID,
                        "model.id": attemptModelRef.id,
                        "session.prompt.reported": reportedPrompt !== undefined,
                        "session.prompt.tokens": reportedPrompt ?? 0,
                        "session.estimated.tokens": estimatedPrompt,
                        "session.estimate.comparable": comparable,
                        "session.estimate.ratio": comparable
                          ? Math.round((reportedPrompt! / estimatedPrompt) * 100) / 100
                          : 0,
                      }),
                    ),
                  )
                },
              })
      let steerInterrupt = false
      let openThought: string | undefined
      let closeThought: string | undefined
      let sawToolCall = false
      let lastSteerCheck = Date.now()
      let lastEventAt = Date.now()
      const writing = { produced: false, replying: false, callingTool: false, blank: true }
      let replyTail = ""
      let sensedSince: number | undefined
      const senseDue = (now: number): boolean => {
        if (senseInbox === undefined || steerInterrupt || sawToolCall || writing.callingTool) return false
        if (!senseInbox.sensed()) {
          sensedSince = undefined
          return false
        }
        sensedSince ??= now
        if (!writing.produced) return true
        if (touchInThought && !writing.replying) return now - lastEventAt >= Visceral.SENSE_STALL_MS
        return writing.blank || now - sensedSince >= Visceral.SENSE_BOUNDARY_MS
      }
      const cutForSense = (): void => {
        steerInterrupt = true
        needsContinuation = true
      }
      const interruptWatch = Effect.gen(function* () {
        for (;;) {
          yield* Effect.sleep(Duration.millis(Visceral.SENSE_POLL_MS))
          if (steerInterrupt) return
          if (senseInbox !== undefined) {
            yield* senseInbox.notice
            if (senseDue(Date.now())) return cutForSense()
          }
          if (!sawToolCall && Date.now() - lastSteerCheck >= STEER_POLL_MS) {
            lastSteerCheck = Date.now()
            if (yield* SessionInput.hasPendingFromOperator(db, session.id).pipe(Effect.orElseSucceed(() => false))) {
              steerInterrupt = true
              needsContinuation = true
              yield* Log.event("session.steer.stream.interrupted", { "session.id": session.id })
              return
            }
          }
        }
      })
      const mutedThisStep = (yield* Restraint.of(db, session.id)).muted
      const consumeProviderStream = (stream: Stream.Stream<import("@novaclaw/llm").LLMEvent, LLMError>) =>
        ProviderStreamLiveness.runForEach(
          (mutedThisStep ? MuteSpeech.unsaid(stream, Restraint.silenced(operatorName)) : stream).pipe(
            Stream.takeWhile(() => !steerInterrupt),
            Stream.interruptWhen(interruptWatch),
          ),
          harness.providerStallTimeoutMs,
          publisher.hasAssistantStarted,
          (event) =>
            Effect.gen(function* () {
              const now = Date.now()
              const gap = now - lastEventAt
              if (gap > 5000)
                process.stderr.write(
                  `[stage] mark:llm-event-gap at=${now} pid=${process.pid} session=${session.id} gapMs=${gap} type=${event.type}\n`,
                )
              lastEventAt = now
              if (senseInbox !== undefined) yield* senseInbox.notice
              if (event.type === "tool-call") sawToolCall = true
              if (LLMEvent.is.textDelta(event) || LLMEvent.is.reasoningDelta(event)) {
                writing.produced = writing.produced || event.text.trim() !== ""
                writing.blank = /\s$/.test(event.text)
                if (affectLive !== undefined && !event.id.startsWith(ReasoningBudget.FELT_PREFIX))
                  yield* AffectRun.feed(db, affectLive, {
                    text: event.text,
                    channel: LLMEvent.is.reasoningDelta(event) ? "thinking" : "speaking",
                  })
                if (introspection !== undefined && LLMEvent.is.reasoningDelta(event) && !event.id.startsWith(ReasoningBudget.FELT_PREFIX)) {
                  const chunk = introspection.chunker.push(event.text)
                  if (chunk !== undefined) yield* introspect(session.id, chunk, introspection.failed)
                }
              }
              if (LLMEvent.is.textDelta(event) && !event.id.startsWith(ReasoningBudget.FELT_PREFIX))
                replyTail = (replyTail + event.text).slice(-CUT_REPLY_TAIL)
              if (event.type === "text-start") writing.replying = true
              if (event.type === "tool-input-start") writing.callingTool = true
              if (LLMEvent.is.reasoningStart(event) || LLMEvent.is.reasoningDelta(event)) openThought = event.id
              else if (event.type === "reasoning-end" || event.type === "text-start" || event.type === "tool-input-start")
                openThought = undefined
              if (event.type === "finish") {
                const reported = ProviderCapability.servingIdentityOf(event.providerMetadata)
                if (reported !== undefined) {
                  yield* models.observeServing({ providerID: model.provider, id: model.id }, reported)
                  yield* SessionExecutionAttempt.servedByCurrent(reported)
                }
              }
              if (
                shouldCheckForSteer({
                  sawToolCall,
                  alreadyCut: steerInterrupt,
                  now: Date.now(),
                  lastCheck: lastSteerCheck,
                })
              ) {
                lastSteerCheck = Date.now()
                steerInterrupt = yield* SessionInput.hasPendingFromOperator(db, session.id).pipe(
                  Effect.orElseSucceed(() => false),
                )
                if (steerInterrupt) {
                  needsContinuation = true
                  closeThought = openThought
                  yield* Log.event("session.steer.stream.interrupted", { "session.id": session.id })
                }
              }
              if (senseDue(now)) cutForSense()
              if (overflowFailure || publisher.hasProviderError()) return
              if (LLMEvent.is.providerError(event)) {
                if (isContextOverflowFailure(event) && !publisher.hasAssistantStarted()) {
                  overflowFailure = event
                  return
                }
                if (mediaLimitFailure(event) !== undefined && !publisher.hasAssistantStarted()) {
                  mediaLimitFailureEvent = event
                  return
                }
              }
              yield* publisher.noteOutputReceived(event)
              yield* publish(
                LLMEvent.is.providerError(event)
                  ? { ...event, retryable: ProviderRetry.canRecoverOnAnotherRoute(undefined) }
                  : event,
              )
              if (closeThought !== undefined) {
                const thought = closeThought
                closeThought = undefined
                yield* publish(LLMEvent.reasoningDelta({ id: thought, text: interruptedThought(operatorName) }))
              }
              if (event.type !== "tool-call" || event.providerExecuted) return
              if (!toolMaterialization) {
                yield* withPublication(
                  publisher.failUnsettledTools({
                    message: "Tools are disabled after the maximum agent steps",
                    _tag: "ToolFailure",
                  }),
                )
                return
              }
              needsContinuation = true
              const assistantMessageID = yield* publisher.assistantMessageID(event.id)
              if (chargedTokens === 0 && outboundPromptTokens > 0) {
                chargedTokens = outboundPromptTokens
                const prefill = prefillCredit(dispatchSlot.deviceKey)
                yield* scheduler.report({
                  ...dispatchSlot,
                  costTokens: chargedTokens,
                  ...(prefill > 0 ? { prefillMs: prefill } : {}),
                })
              }
              yield* scheduler.release({ ...dispatchSlot, midTurn: true })
              const reservedImages = imageBudget.reserve()
              yield* Effect.uninterruptibleMask((restore) =>
                restore(
                  toolMaterialization.settle({
                    sessionID: session.id,
                    agent: agent.id,
                    assistantMessageID,
                    model: {
                      providerID: modelRef?.providerID ?? String(model.provider),
                      id: modelRef?.id ?? String(model.id),
                      ...(ran?.name === undefined ? {} : { name: ran.name }),
                    },
                    attachmentPaths,
                    directory: location.directory,
                    imageBudget: { limit: modelImageLimit, held: reservedImages },
                    timing: {
                      begin: (phase) =>
                        Effect.gen(function* () {
                          const close = timing.begin(phase)
                          yield* publishLiveTiming()
                          return () => Effect.sync(close).pipe(Effect.andThen(publishLiveTiming()))
                        }),
                    },
                    call: event,
                  }),
                ).pipe(
                  Effect.flatMap((settlement) =>
                    Effect.gen(function* () {
                      const modelSettlement = yield* summarizeToolSettlement(
                        settlement,
                        model,
                        modelGuard,
                        ownSeat,
                      )
                      if (modelSettlement.halted === true) policyHalted = true
                      if (modelSettlement.result.type === "content")
                        imageBudget.handed(
                          modelSettlement.result.value.filter(
                            (entry) => entry.type === "file" && entry.mime.toLowerCase().startsWith("image/"),
                          ).length,
                        )
                      yield* deliverNudges(
                        session.id,
                        String(agent.id),
                        {
                          type: "tool",
                          id: event.id,
                          name: event.name,
                          input: event.input,
                          output: modelSettlement.result,
                        },
                        !ShortChat.enabled(config.shortChat),
                      )
                      if (!ShortChat.enabled(config.shortChat)) {
                        const edited = yield* Effect.promise(() =>
                          Nudge.editedFileEvents(
                            {
                              type: "tool",
                              id: event.id,
                              name: event.name,
                              input: event.input,
                              output: modelSettlement.result,
                            },
                            location.directory,
                          ),
                        )
                        for (const editedFile of edited) {
                          if (yield* deliverNudges(session.id, String(agent.id), editedFile))
                            deliveredFileSizes.set(fileKey(editedFile.path), editedFile.sizeBytes)
                        }
                      }
                      const misplaced =
                        Visceral.insideTool(visceralDefinitions, event.name, event.input) ??
                        Visceral.soughtAsTool(visceralDefinitions, event.name, event.input, operatorName)
                      yield* publish(
                        LLMEvent.toolResult({
                          id: event.id,
                          name: event.name,
                          result: misplaced === undefined ? modelSettlement.result : withNote(modelSettlement.result, misplaced),
                          output: modelSettlement.output,
                        }),
                        modelSettlement.outputPaths ?? [],
                      )
                    }),
                  ),
                ),
              )
                // ⚠️ On EVERY exit, including a failed or interrupted settlement. A reservation that is
                // never dropped is a budget slot lost for the rest of the turn — conservative, but it
                // would make a dead fiber quietly withhold the next call's images.
                .pipe(Effect.ensuring(Effect.sync(imageBudget.release)), FiberSet.run(toolFibers))
            }),
          harness.providerAttemptTimeoutMs,
          prefillBoundMs,
          providerActivity,
          ProviderStreamLiveness.outputCapChars(
            (request.generation?.maxTokens ?? model.route.defaults.limits?.output ?? 0) +
              (budgetApplies ? (thinkingBudget ?? 0) : 0),
          ),
        ).pipe(
          Effect.ensuring(withPublication(publisher.flush())),
          Effect.ensuring(affectLive === undefined ? Effect.void : AffectRun.finish(db, affectLive)),
        )

      const consumeWithGuard = (stream: Stream.Stream<import("@novaclaw/llm").LLMEvent, LLMError>) =>
        models
          .guardDispatch(catalogModelRef, consumeProviderStream(stream))
          .pipe(
            Effect.catchTag("SessionRunnerModel.ModelUnavailableError", () =>
              Effect.die(retryOnReplacedModel(currentStep)),
            ),
          )

      const dispatchSlot = ownSeat
      const leaveQueue =
        substituted === undefined || config.noSubstitute === true
          ? undefined
          : {
              when: Effect.gen(function* () {
                for (;;) {
                  yield* Effect.sleep(Duration.millis(QUEUE_RECHECK_MS))
                  if (yield* models.assignedRecovered(substituted.requested).pipe(Effect.orElseSucceed(() => false))) {
                    yield* Log.event("session.model.requeued", {
                      "session.id": session.id,
                      "model.requested": `${substituted.requested.providerID}/${substituted.requested.id}`,
                      "device.key": scheduledDevice.key,
                    })
                    return
                  }
                }
              }),
              then: () => retryOnReplacedModel(currentStep),
            }
      const generation = (stream: Exit.Exit<void, LLMError>, restore: ProviderDispatch.Restore) =>
        Effect.gen(function* () {
          const failure =
            stream._tag === "Failure" ? Option.getOrUndefined(Cause.findErrorOption(stream.cause)) : undefined
          if (
            failure !== undefined &&
            !publisher.hasAssistantStarted() &&
            isModelMissing(String(failure.message ?? ""))
          ) {
            const dead = modelRef ?? { providerID: String(model.provider), id: String(model.id) }
            ModelHealth.retired(dead)
            const replacement = yield* models
              .resolve({ ...session, model: undefined }, { requested: false })
              .pipe(Effect.orElseSucceed(() => undefined))
            const ref =
              replacement === undefined
                ? undefined
                : ModelV2.Ref.make({
                    providerID: ProviderV2.ID.make(String(replacement.provider)),
                    id: ModelV2.ID.make(String(replacement.id)),
                  })
            if (ref !== undefined && `${ref.providerID}/${ref.id}` !== `${dead.providerID}/${dead.id}`) {
              yield* events
                .publish(SessionEvent.ModelSwitched, {
                  sessionID: session.id,
                  messageID: SessionMessage.ID.create(),
                  timestamp: yield* DateTime.now,
                  model: ref,
                })
                .pipe(Effect.ignore)
              yield* Log.event("session.model.retired", {
                "session.id": session.id,
                "model.retired": `${dead.providerID}/${dead.id}`,
                "model.used": `${ref.providerID}/${ref.id}`,
              })
              return yield* Effect.die(retryOnReplacedModel(currentStep))
            }
          }
          const discovered = mediaLimitFailure(mediaLimitFailureEvent ?? failure)
          if (discovered !== undefined && !publisher.hasAssistantStarted()) {
            const key = imageLimitKey(modelRef)
            const known = key === undefined ? undefined : discoveredImageLimits.get(key)
            if (known === undefined || discovered < known) {
              if (key !== undefined) discoveredImageLimits.set(key, discovered)
              if (modelRef !== undefined) yield* models.rememberImageLimit(modelRef, discovered).pipe(Effect.ignore)
              yield* Log.event("session.media.limit.learned", {
                "session.id": session.id,
                "media.limit": discovered,
              })
              return yield* Effect.die(retryUnderImageBudget(currentStep))
            }
            if (mediaLimitFailureEvent) yield* publish(mediaLimitFailureEvent)
          }
          const recoveryFailure = overflowProviderError(overflowFailure ?? failure)
          if (
            recoveryFailure !== undefined &&
            RepetitionFloor.rejectsRepetitionPenalty(recoveryFailure.message) &&
            !publisher.hasAssistantStarted()
          ) {
            const endpoint = model.route.endpoint.baseURL
            if (!RepetitionFloor.isFloorRejected(endpoint)) {
              RepetitionFloor.rememberFloorRejected(endpoint)
              yield* models.rememberRepetitionFloor(endpoint).pipe(Effect.ignore)
              yield* Log.event("session.repetition.disabled", {
                "session.id": session.id,
                "provider.endpoint": Endpoint.endpointKey(endpoint) ?? "unknown",
              })
              return yield* Effect.die(retryWithoutRepetitionFloor(currentStep))
            }
          }
          if (
            failure !== undefined &&
            !publisher.hasAssistantStarted() &&
            ProviderSession.rejectsMissingSession(String(failure.message ?? ""))
          ) {
            const endpoint = model.route.endpoint.baseURL
            const key = Endpoint.endpointKey(endpoint)
            if (key !== undefined && !ProviderSession.isAffinityKnown(endpoint)) {
              const header =
                ProviderSession.requiredHeaderFrom(String(failure.message ?? "")) ??
                ProviderSession.FALLBACK_AFFINITY_HEADER
              ProviderSession.rememberAffinity(endpoint, header)
              yield* models.rememberSessionAffinity(endpoint, header).pipe(Effect.ignore)
              yield* Log.event("session.affinity.enabled", {
                "session.id": session.id,
                "provider.endpoint": key,
              })
              return yield* Effect.die(retryWithSessionAffinity(currentStep))
            }
          }
          const servedWindow = recoveryFailure === undefined ? undefined : contextLimitFrom(recoveryFailure.message)
          const believedWindow = model.route.defaults.limits?.context
          const windowMismatch =
            servedWindow !== undefined && believedWindow !== undefined && servedWindow < believedWindow
          if (windowMismatch) {
            const modelName = `${String(model.id)} at ${String(model.provider)}`
            yield* Log.event("session.context.window.mismatch", {
              "session.id": session.id,
              "provider.model": `${String(model.provider)}/${String(model.id)}`,
              "context.window.believed": believedWindow,
              "context.window.served": servedWindow,
            })
            yield* events
              .publish(SessionEvent.Synthetic, {
                sessionID: session.id,
                messageID: SessionMessage.ID.create(),
                timestamp: yield* DateTime.now,
                text: contextMismatchNotice(modelName, believedWindow, servedWindow),
              })
              .pipe(Effect.ignore)
            yield* SessionExecutionAttempt.markInterrupted(db, session.id)
            nudgeStops.add(session.id)
          }
          const recoveryPlan =
            recoveryFailure === undefined
              ? undefined
              : OverflowRecoveryPolicy.plan({
                  failure: recoveryFailure,
                  originalPromptTokens: promptTokensFrom(recoveryFailure.message) ?? outboundPromptTokens,
                  recoveryAttempts: 0,
                })
          if (
            recoverOverflow &&
            !windowMismatch &&
            !publisher.hasAssistantStarted() &&
            recoveryFailure !== undefined &&
            recoveryPlan?.action === "compress" &&
            (yield* restore(
              inTurnPhase(session.id, "compaction", attemptCompaction(prepared, recoverOverflow, {
                sessionID: session.id,
                scratchFolder: prepared.agent.id ? Scratch.forAgent(String(prepared.agent.id)) : undefined,
                entries,
                model,
                guard: modelGuard,
                request,
                fixedPromptTokens: PromptEstimate.whole({ ...openingRequest, messages: [] }, routeProfile.imagePatchPixels),
                replacedPrefixTokens,
                imagePatchPixels: routeProfile.imagePatchPixels,
                promptEstimate: resolveOutbound(request),
                overflowPromptTokens: recoveryPlan.originalPromptTokens,
                overflowTargetTokens: recoveryPlan.targetPromptTokens,
                seat: ownSeat,
              }, "auto", currentStep)),
            ))
          )
            return yield* Effect.die(
              continueAfterOverflowCompaction(currentStep, {
                plan: recoveryPlan,
                failure: recoveryFailure,
                failedRoute: routeProfileScope,
              }),
            )
          if (overflowFailure) yield* publish(overflowFailure)
          const llmFailure = failure instanceof LLMError ? failure : undefined
          if (
            llmFailure &&
            !publisher.hasProviderError() &&
            publisher.stepSettlement()?.finish !== undefined &&
            publisher.stepSettlement()?.finish !== "error" &&
            ProviderRetry.isBrokenResponse(llmFailure)
          ) {
            handledResponseFailure = true
            yield* Log.event("session.provider.response.broken", {
              "session.id": session.id,
              "session.provider.reason": llmFailure.reason._tag,
              "session.provider.message": llmFailure.reason.message,
            })
          } else if (
            llmFailure &&
            !publisher.hasProviderError() &&
            publisher.hasAssistantStarted() &&
            (publisher.stepSettlement() === undefined || publisher.stepSettlement()?.finish === "error") &&
            ProviderRetry.isBrokenResponse(llmFailure)
          ) {
            brokenResponse = true
            handledResponseFailure = true
            needsContinuation = true
            yield* Log.event("session.provider.response.broken", {
              "session.id": session.id,
              "session.provider.reason": llmFailure.reason._tag,
              "session.provider.message": llmFailure.reason.message,
            })
            yield* withPublication(publisher.breakAssistant())
          } else if (llmFailure && !publisher.hasProviderError()) {
            if (llmFailure.reason._tag === "Transport" && llmFailure.reason.kind === "Stalled")
              yield* Log.event("session.provider.stalled", {
                "session.id": session.id,
                "session.provider.reason": llmFailure.reason._tag,
                "session.provider.message": llmFailure.reason.message,
              })
            if (
              llmFailure.reason._tag === "Transport" &&
              (llmFailure.reason.kind === "Stalled" || llmFailure.reason.kind === "Timeout") &&
              !publisher.hasAssistantStarted()
            )
              StallTaxonomy.recordFailure({
                cause:
                  `${providerRecovery.model.providerID}/${providerRecovery.model.id} accepted the request ` +
                  `and produced no first event (${llmFailure.reason.kind})`,
                session: session.id,
                classification: "provider-no-first-event",
              })
            yield* withPublication(
              publisher.failUnsettledTools(
                { message: "Provider did not return a tool result", _tag: "ToolFailure" },
                true,
              ),
            )
            yield* withPublication(
              publisher.failAssistant({
                message: llmFailure.reason.message,
                _tag: llmFailure.reason._tag,
                retryable: ProviderRetry.canRecoverOnAnotherRoute(llmFailure),
                ...(ProviderRetry.statusCode(llmFailure) === undefined
                  ? {}
                  : { status: ProviderRetry.statusCode(llmFailure) }),
              }),
            )
          } else if (
            stream._tag === "Success" &&
            !publisher.hasAssistantStarted() &&
            !publisher.hasProviderError() &&
            overflowFailure === undefined &&
            !steerInterrupt &&
            !needsContinuation
          ) {
            yield* Log.event("session.provider.response.empty", { "session.id": session.id })
            emptyResponse = true
            yield* withPublication(
              publisher.failAssistant({
                message: "The provider returned an empty response",
                _tag: "InvalidProviderOutput",
                retryable: true,
              }),
            )
          }
          const ranOn =
            modelRef ??
            ModelV2.Ref.make({
              providerID: ProviderV2.ID.make(String(model.provider)),
              id: ModelV2.ID.make(String(model.id)),
            })
          const turnFailed = publisher.hasAssistantFailed() && !handledResponseFailure
          const canRecoverOnAnotherRoute = ProviderRetry.canRecoverOnAnotherRoute(llmFailure)
          const providerHalted = turnFailed && !canRecoverOnAnotherRoute
          const reroutableProviderFailure =
            turnFailed && canRecoverOnAnotherRoute && !(stream._tag === "Failure" && Cause.hasInterrupts(stream.cause))
          let providerFailureRecorded = false
          if (turnFailed) {
            if (isModelMissing(publisher.assistantFailureMessage() ?? "")) {
              ModelHealth.retired(ranOn)
              const replacement = yield* models
                .resolve({ ...session, model: undefined }, { requested: false })
                .pipe(Effect.orElseSucceed(() => undefined))
              const replacementRef =
                replacement === undefined
                  ? undefined
                  : ModelV2.Ref.make({
                      providerID: ProviderV2.ID.make(String(replacement.provider)),
                      id: ModelV2.ID.make(String(replacement.id)),
                    })
              const healed =
                replacementRef !== undefined &&
                `${replacementRef.providerID}/${replacementRef.id}` !== `${ranOn.providerID}/${ranOn.id}`
              if (healed || session.model !== undefined) {
                yield* events
                  .publish(SessionEvent.ModelSwitched, {
                    sessionID: session.id,
                    messageID: SessionMessage.ID.create(),
                    timestamp: yield* DateTime.now,
                    model: healed ? replacementRef! : null,
                  })
                  .pipe(Effect.ignore)
                yield* Log.event("session.model.retired", {
                  "session.id": session.id,
                  "model.retired": `${ranOn.providerID}/${ranOn.id}`,
                  "model.used": healed ? `${replacementRef!.providerID}/${replacementRef!.id}` : "none",
                })
              }
            } else if (aliveButSlow(llmFailure)) {
              yield* Log.event("session.provider.slow", {
                "session.id": session.id,
                "provider.model": `${ranOn.providerID}/${ranOn.id}`,
                "session.provider.message": publisher.assistantFailureMessage() ?? "no first event",
              })
            } else {
              const failedAt = yield* Clock.currentTimeMillis
              ModelHealth.failed(ranOn, failedAt)
              const failureDetail = providerFailureDetail(publisher.assistantFailureMessage(), llmFailure)
              providerFailureRecorded = yield* models.providerFailed(
                ranOn,
                failedAt,
                ProviderRecovery.faultOf(llmFailure?.reason),
                failureDetail,
                ProviderRecovery.retryOptions(llmFailure?.reason, Math.random()),
              )
              if (providerFailureRecorded)
                StallTaxonomy.recordFailure({
                  cause: `provider-failure: ${ranOn.providerID}/${ranOn.id}: ${failureDetail ?? publisher.assistantFailureMessage() ?? "the endpoint failed"}`,
                  session: session.id,
                  classification: "provider-failure",
                })
            }
          } else if (!publisher.hasAssistantFailed()) {
            // Liveness is evidence of generation, not the absence of an error. A model that answers
            // 200 and emits nothing must not earn a recovery, or a dead endpoint keeps clearing its
            // own failures.
            if (publisher.generatedTokens() > 0) {
              ModelHealth.succeeded(ranOn)
              yield* models.providerSucceeded(ranOn)
            }
          }
          if (stream._tag === "Failure" && Cause.hasInterrupts(stream.cause)) yield* FiberSet.clear(toolFibers)
          const settled = yield* restore(awaitToolFibers(toolFibers)).pipe(Effect.exit)
          if (
            (stream._tag === "Failure" && Cause.hasInterrupts(stream.cause)) ||
            (settled._tag === "Failure" && Cause.hasInterrupts(settled.cause))
          ) {
            yield* FiberSet.clear(toolFibers)
            yield* withPublication(
              publisher.failUnsettledTools({
                message: "Tool execution interrupted",
                _tag: "Interrupted",
                retryable: false,
              }),
            )
            if (publisher.hasActiveAssistant())
              yield* withPublication(
                publisher.failAssistant({
                  message: "Provider turn interrupted",
                  _tag: "Interrupted",
                  retryable: false,
                }),
              )
          }
          if (settled._tag === "Failure" && !Cause.hasInterrupts(settled.cause)) {
            const failure = Cause.squash(settled.cause)
            const message = failure instanceof Error ? failure.message : String(failure)
            yield* withPublication(
              publisher.failUnsettledTools({ message: `Tool execution failed: ${message}`, _tag: "ToolFailure" }),
            )
          }
          if (brokenResponse)
            yield* withPublication(
              publisher.failUnsettledTools({
                message: "The model reply ended before this tool call was complete",
                _tag: "ToolFailure",
              }),
            )
          const stepSettlement = publisher.stepSettlement()
          if (stepSettlement && !publisher.hasProviderError()) {
            const endSnapshot = ShortChat.enabled(config.shortChat)
              ? undefined
              : yield* Effect.gen(function* () {
                  yield* timingStart("snapshot-after")
                  const captured = yield* snapshots.capture({
                    timing: { start: timing.detailStart, end: timing.detailEnd },
                  })
                  yield* timingEnd("snapshot-after")
                  return captured
                })
            const files =
              startSnapshot && endSnapshot
                ? yield* snapshots
                    .files({ from: startSnapshot, to: endSnapshot })
                    .pipe(Effect.catch(() => Effect.succeed(undefined)))
                : undefined
            if (files?.length) {
              const changed = yield* Effect.promise(() =>
                Nudge.fileEditEvents(files, location.root, `snapshot:${assistantMessageID}`),
              )
              for (const editedFile of changed)
                if (deliveredFileSizes.get(fileKey(editedFile.path)) !== editedFile.sizeBytes)
                  yield* deliverNudges(session.id, String(agent.id), editedFile)
            }
            for (const channel of ["reasoning", "answer", "tool"] as const) {
              const tokens = stepSettlement.channels[channel]
              if (tokens <= 0) continue
              yield* deliverNudges(session.id, String(agent.id), {
                type: "step-tokens",
                id: `${assistantMessageID}:${channel}`,
                channel,
                tokens,
              })
            }

            yield* withPublication(
              events.publish(SessionEvent.Step.Ended, {
                sessionID: session.id,
                timestamp: yield* DateTime.now,
                assistantMessageID: yield* publisher.startAssistant(),
                finish: stepSettlement.finish,
                tokens: stepSettlement.tokens,
                context: {
                  window: packed.contextSize,
                  estimatedTokens: packed.estimatedTokens,
                  findings: [...packed.findings],
                  ...(providerPromptAnchor === undefined ? {} : { promptAnchor: providerPromptAnchor }),
                },
                timing: timing.snapshot(),
                snapshot: endSnapshot,
                files,
              }),
            )
            yield* SessionPatch.patchSessionRecord({ db, events }, session.id, (info) => info).pipe(Effect.ignore)
          }
          if (publisher.hasProviderError())
            yield* withPublication(
              publisher.failUnsettledTools({
                message: "Tool execution interrupted",
                _tag: "Interrupted",
                retryable: false,
              }),
            )
          if (stream._tag === "Success" && !publisher.hasProviderError())
            yield* withPublication(
              publisher.failUnsettledTools(
                { message: "Provider did not return a tool result", _tag: "ToolFailure" },
                true,
              ),
            )
          if (
            stream._tag === "Failure" &&
            !handledResponseFailure &&
            !providerHalted &&
            !(reroutableProviderFailure && providerFailureRecorded)
          )
            return yield* Effect.failCause(stream.cause)
          if (settled._tag === "Failure" && Cause.hasInterrupts(settled.cause))
            return yield* Effect.failCause(settled.cause)
          const stepPrefix: SessionPrefix = {
            request,
            guard: prefixGuard,
            seat: ownSeat,
            through: context.at(-1)?.id,
            render: (messages) =>
              HarnessVoice.messagesSpokenTo(
                toLLMMessages(
                  messages,
                  model,
                  modelCapabilities,
                  modelImageLimit,
                  ShortChat.enabled(config.shortChat) ? "chat" : "agent",
                  sensed,
                  outcomeWords,
                ),
                operatorName,
              ),
          }
          rememberPrefix(session.id, stepPrefix)
          return {
            needsContinuation: !publisher.hasProviderError() && needsContinuation,
            policyHalted,
            step: currentStep,
            finish: stepSettlement?.finish,
            brokenResponse,
            cutReply:
              steerInterrupt && writing.replying && !sawToolCall && CutReply.midSentence(replyTail) ? replyTail : undefined,
            emptyResponse,
            providerHalted,
            providerFailed: reroutableProviderFailure && providerFailureRecorded ? ranOn : undefined,
            maxProviderAttempts,
            offeredTools: toolMaterialization?.definitions.map((definition) => definition.name) ?? [],
            toolSideEffects: toolMaterialization?.sideEffects,
            model,
            scheduledDevice,
            seat: ownSeat,
            prefix: stepPrefix,
          }
        })
      const attemptID = EventV2.ID.create()
      const startedAt = yield* DateTime.now
      const providerRecovery = {
        attemptID,
        assistantMessageID,
        model: attemptModelRef,
        startedAt,
        toolProtocol: false,
      }
      yield* SessionExecutionAttempt.providerStartedCurrent(providerRecovery)
      yield* events.publish(SessionEvent.ProviderAttempt.Started, {
        sessionID: session.id,
        timestamp: startedAt,
        recovery: providerRecovery,
      })
      yield* timingEnd("provider-setup")
      return yield* ProviderDispatch.openWith(
        {
          events,
          scheduler,
          sessionID: session.id,
          slot: dispatchSlot,
          ...(leaveQueue === undefined ? {} : { leaveQueue }),
          maxAttempts: maxProviderAttempts,
          hasOutput: publisher.hasAssistantStarted,
          costTokens: () => {
            if (publisher.hasProviderError()) return undefined
            const settlement = publisher.stepSettlement()
            if (settlement === undefined) return undefined
            const remainder = settlement.tokens.input + settlement.tokens.output - chargedTokens
            return remainder > 0 ? remainder : undefined
          },
          prefillMs: () => {
            const credit = prefillCredit(dispatchSlot.deviceKey)
            return credit > 0 ? credit : undefined
          },
          hasMoreWork: () => needsContinuation || config.type === "goal-oriented",
          plan,
          consume: consumeWithGuard,
          onGranted: () =>
            Effect.gen(function* () {
              process.stderr.write(
                `[stage] mark:provider-grant at=${Date.now()} pid=${process.pid} session=${session.id} model=${providerRecovery.model.id}` +
                  ` catalog=${catalogModelRef.providerID}/${catalogModelRef.id}\n`,
              )
              yield* SessionExecutionAttempt.advanceCurrent("provider")
              yield* SessionExecutionAttempt.providerStartedCurrent({
                ...providerRecovery,
                dispatchedAt: yield* DateTime.now,
              })
            }),
          timing: {
            queued: timing.queued,
            admitted: timing.admitted,
            attemptStarted: timing.attemptStarted,
            attemptSettled: timing.attemptSettled,
            live: timing.live,
          },
        },
        generation,
      ).pipe(
        Effect.onExit((exit) =>
          events
            .publish(SessionEvent.ProviderAttempt.Settled, {
              sessionID: session.id,
              timestamp: DateTime.makeUnsafe(Date.now()),
              attemptID,
              outcome:
                exit._tag === "Success" ? "completed" : Cause.hasInterrupts(exit.cause) ? "interrupted" : "failed",
            })
            .pipe(Effect.andThen(SessionExecutionAttempt.providerSettledCurrent(attemptID)), Effect.ignore),
        ),
      )
    }, Effect.scoped)
    type RunTurn = (
      sessionID: SessionSchema.ID,
      harness: Harness,
      promotion: SessionInput.Delivery | undefined,
      step: number,
      timing?: TurnTiming.Recorder,
      compactionChecked?: boolean,
    ) => Effect.Effect<
      {
        readonly needsContinuation: boolean
        readonly policyHalted: boolean
        readonly step: number
        readonly finish: string | undefined
        readonly brokenResponse: boolean
        readonly cutReply: string | undefined
        readonly emptyResponse: boolean
        readonly providerHalted: boolean
        readonly providerFailed: ModelV2.Ref | undefined
        readonly maxProviderAttempts: number
        readonly offeredTools: readonly string[]
        readonly toolSideEffects?: Readonly<Record<string, SessionExecutionAttempt.ToolSideEffect>>
        readonly model: Parameters<typeof LLM.request>[0]["model"]
        readonly scheduledDevice: SessionRunnerModel.ScheduledDevice
        readonly seat: SessionScheduler.AdmitInput
        readonly prefix: SessionPrefix
      },
      RunError
    >

    type RunTurnEffect = ReturnType<RunTurn>
    const runAfterOverflowCompaction: (
      sessionID: SessionSchema.ID,
      harness: Harness,
      promotion: SessionInput.Delivery | undefined,
      step: number,
      recovery: OverflowRecovery,
      timing?: TurnTiming.Recorder,
    ) => RunTurnEffect = Effect.fnUntraced(function* (
      sessionID,
      harness,
      promotion,
      step,
      recovery,
      timing = TurnTiming.make(),
    ) {
      return yield* runTurnAttempt(sessionID, harness, promotion, step, undefined, recovery, timing, true).pipe(
        Effect.catchDefect(
          Effect.fnUntraced(function* (defect) {
            if (!(defect instanceof TurnTransitionError)) return yield* Effect.die(defect)
            if (defect.transition._tag === "RetryOnReplacedModel")
              return yield* runAfterOverflowCompaction(
                sessionID,
                harness,
                undefined,
                defect.transition.step,
                recovery,
                timing,
              )
            if (defect.transition._tag === "RetryUnderImageBudget")
              return yield* runAfterOverflowCompaction(
                sessionID,
                harness,
                undefined,
                defect.transition.step,
                recovery,
                timing,
              )
            if (defect.transition._tag === "ContinueAfterOverflowCompaction")
              return yield* Effect.die("Post-compaction provider attempt cannot recover another overflow")
            yield* Effect.yieldNow
            return yield* runAfterOverflowCompaction(
              sessionID,
              harness,
              undefined,
              defect.transition.step,
              recovery,
              timing,
            )
          }),
        ),
      )
    })

    const runTurn: RunTurn = Effect.fnUntraced(function* (
      sessionID,
      harness,
      promotion,
      step,
      timing = TurnTiming.make(),
      compactionChecked = false,
    ) {
      return yield* runTurnAttempt(
        sessionID,
        harness,
        promotion,
        step,
        harness.compaction.compactAfterOverflow,
        undefined,
        timing,
        compactionChecked,
      ).pipe(
        Effect.catchDefect(
          Effect.fnUntraced(function* (defect) {
            if (!(defect instanceof TurnTransitionError)) return yield* Effect.die(defect)
            yield* Effect.yieldNow
            if (defect.transition._tag === "RetryOnReplacedModel")
              return yield* runTurn(sessionID, harness, undefined, defect.transition.step, timing)
            if (defect.transition._tag === "ContinueAfterOverflowCompaction")
              return yield* runAfterOverflowCompaction(
                sessionID,
                harness,
                undefined,
                defect.transition.step,
                defect.transition.recovery,
                timing,
              )
            return yield* runTurn(
              sessionID,
              harness,
              undefined,
              defect.transition.step,
              timing,
              compactionChecked || defect.transition._tag === "ContinueAfterCompaction",
            )
          }),
        ),
      )
    })

    const runManualCompaction = Effect.fn("SessionRunner.manualCompaction")(function* (
      sessionID: SessionSchema.ID,
      compaction: Harness["compaction"],
      options: { readonly breakLoop?: boolean; readonly replaceAll?: boolean } = {},
    ) {
      const prepared = yield* prepareTurn(sessionID)
      if (prepared === undefined) {
        if (options.replaceAll === true) return
        yield* events.publish(SessionEvent.Synthetic, {
          sessionID,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          text: "⚠️ Compaction didn't run here — another window or instance owns this chat right now. Try again from there, or once it is idle.",
        })
        return
      }
      const { session, model, scheduledDevice, entries } = prepared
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
            promptResidualRatios: [],
            firstEventMs: [],
            imagePatchPixels: Token.DEFAULT_IMAGE_PATCH_PIXELS,
            prefixCacheRetentionTokens: undefined,
            servedBy: undefined,
          })),
        )
      const priorTools = residentToolPrefix.get(session.id) ?? []
      const nextTools = ToolRegistry.nativeDefinitions(
        priorTools,
        model.route.defaults.limits?.context === undefined
          ? undefined
          : Math.floor(model.route.defaults.limits.context * 0.2),
      )
      const operatorName = Operator.ownerName(yield* agents.get(AgentV2.OWNER_ID).pipe(Effect.orElseSucceed(() => undefined)))
      const assembled = LLM.request({
        model,
        system: prepared.system.baseline ? [SystemPart.make(prepared.system.baseline)] : [],
        messages: HarnessVoice.messagesSpokenTo(
          toLLMMessages(
            entries.map((entry) => entry.message),
            model,
            undefined,
            undefined,
            "agent",
            undefined,
            Visceral.wordsOf(prepared.agent.info?.outcomeWords),
          ),
          operatorName,
        ),
        tools: TemplateRequest.filledTools(nextTools, { OPERATOR_NAME: operatorName }),
      })
      const cachedPrefix = prefixForModel(sessionPrefixes.get(session.id), model)
      const request =
        (cachedPrefix === undefined ? undefined : extendPrefix(cachedPrefix, yield* getContext(session.id))) ??
        ProviderDispatch.prepare({
          request: assembled,
          promptCacheKey: String(session.id),
          contextSize: model.route.defaults.limits?.context,
          prefixCacheRetentionTokens: routeProfile.prefixCacheRetentionTokens,
          imagePatchPixels: routeProfile.imagePatchPixels,
          minimumResponseReserveTokens: compaction.settings.buffer,
        }).request
      let declined: SessionCompaction.DeclineReason | undefined
      const compacted = yield* inTurnPhase(session.id, "compaction", attemptCompaction(
        prepared,
        compaction.compactAfterOverflow,
        {
          sessionID: session.id,
          scratchFolder: prepared.agent.id ? Scratch.forAgent(String(prepared.agent.id)) : undefined,
          entries,
          model,
          guard: SessionRunnerModel.dispatchGuard(models, prepared.ran),
          request,
          replacedPrefixTokens: Math.max(0, Token.estimateStructured(priorTools) - Token.estimateStructured(nextTools)),
          fixedPromptTokens:
            PromptEstimate.whole({ ...request, messages: [] }, routeProfile.imagePatchPixels) +
            (priorTools.length === 0 ? Math.floor((model.route.defaults.limits?.context ?? 0) * 0.2) : 0),
          imagePatchPixels: routeProfile.imagePatchPixels,
          seat: turnSeat(session.id as string, scheduledDevice, prepared.config, prepared.substituted),
          onDecline: (reason) => {
            declined = reason
          },
          ...(options.breakLoop === true ? { breakLoop: true } : {}),
          ...(options.replaceAll === true ? { replaceAll: true } : {}),
        },
        options.replaceAll === true ? "auto" : "manual",
      ))
      yield* Log.event("session.compaction.manual.settled", {
        "session.id": session.id,
        compacted,
        "compaction.replace-all": options.replaceAll === true,
      })
      if (!compacted && options.replaceAll !== true)
        yield* events.publish(SessionEvent.Synthetic, {
          sessionID: session.id,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          text:
            declined === undefined
              ? "⚠️ Compaction didn't run — see the server log for details."
              : SessionCompaction.declineNotice(declined),
        })
    })

    const consumeManualCompaction = Effect.fn("SessionRunner.consumeManualCompaction")(function* (
      sessionID: SessionSchema.ID,
    ) {
      const requested = yield* compactionRequests.consume(sessionID)
      if (requested === undefined) return false
      const resolution = yield* effective.resolution(sessionID)
      const manual = yield* harnessConfig(resolution.config.agent as AgentV2.ID)
      yield* runManualCompaction(sessionID, manual.compaction, { breakLoop: requested === "break" }).pipe(
        Effect.catchCause((cause: Cause.Cause<unknown>) =>
          Log.event("session.compaction.manual.failed", {
            "session.id": sessionID,
            "session.cause": Log.fault(cause),
          }).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                yield* events.publish(SessionEvent.Synthetic, {
                  sessionID,
                  messageID: SessionMessage.ID.create(),
                  timestamp: yield* DateTime.now,
                  text: "⚠️ Compaction couldn't run — see the server log for details.",
                })
              }).pipe(Effect.ignore),
            ),
          ),
        ),
      )
      return true
    })

    const runStrictDrain = StrictDrain.make({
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
      components,
    })

    const runBody = Effect.fn("SessionRunner.run.body")(function* (input: {
      readonly sessionID: SessionSchema.ID
      readonly force: boolean
    }) {
      nudgeStops.delete(input.sessionID)
      if ((yield* SessionInput.settlePassiveInputs(db, events, input.sessionID)) === "human") return
      yield* hydrateDriveState(input.sessionID)
      yield* consumeManualCompaction(input.sessionID)
      const providerRecovery =
        (yield* SessionExecutionAttempt.providerRecoveryCurrent()) ??
        (yield* store.get(input.sessionID))?.providerRecovery
      let hasSteer = yield* SessionInput.hasPending(db, input.sessionID, "steer")
      const hasQueue = hasSteer ? false : yield* SessionInput.hasPending(db, input.sessionID, "queue")
      let hasSense = yield* feltPending(input.sessionID)
      if (!input.force && !hasSteer && !hasQueue && !hasSense && providerRecovery === undefined) return
      const handoffResolution = yield* effective.resolution(input.sessionID)
      const handoff = handoffResolution.config
      if (handoff.responder === "operator") {
        yield* Log.event("session.control.operator", { "session.id": input.sessionID })
        return
      }
      if (!ShortChat.enabled(handoff.shortChat)) {
        yield* WorkProjects.primeContext(db, events, input.sessionID)
        hasSteer = yield* SessionInput.hasPending(db, input.sessionID, "steer")
      }
      const now = new Date()
      const nudgesEnabled = !ShortChat.enabled(handoff.shortChat)
      const clockNudges = yield* deliverNudges(
        input.sessionID,
        handoff.agent,
        { type: "clock", at: now },
        nudgesEnabled,
      )
      const pressureLevel = yield* resourcePressure.level()
      let ambientNudges = clockNudges
      if (nudgesEnabled && handoff.agent !== undefined) {
        const officerID = String(handoff.agent)
        const officerInfo = yield* agents.get(AgentV2.ID.make(officerID))
        const cycle =
          officerInfo?.scratchCleanup === false
            ? undefined
            : yield* ScratchHorizon.pendingNotice(db, officerID, input.sessionID).pipe(
                Effect.orElseSucceed(() => undefined),
              )
        if (cycle !== undefined)
          ambientNudges += yield* deliverNudges(input.sessionID, handoff.agent, {
            type: "scratch-cleanup",
            id: `${officerID}:${cycle}`,
          })
      }
      if (nudgesEnabled) {
        const compaction = yield* SessionHistory.latestCompaction(db, input.sessionID)
        const listing = yield* Effect.promise(() => ProjectGrounding.readListing(location.directory))
        ambientNudges += yield* deliverNudges(input.sessionID, handoff.agent, {
          type: "working-folder",
          id: `${location.directory}|${compaction?.id ?? ""}`,
          listing: ProjectGrounding.render(location, listing),
        })
      }
      if (pressureLevel === "warning" || pressureLevel === "floor") {
        const event: Nudge.Event = {
          type: "resource",
          level: pressureLevel,
          bucket: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}T${String(now.getHours()).padStart(2, "0")}`,
          detail: yield* resourcePressure.inspect(),
        }
        ambientNudges += yield* deliverNudges(input.sessionID, handoff.agent, event, nudgesEnabled)
      }
      if (ambientNudges > 0) hasSense = true
      if (providerRecovery) {
        yield* failInterruptedTools(input.sessionID)
        yield* events.publish(SessionEvent.ProviderAttempt.Abandoned, {
          sessionID: input.sessionID,
          timestamp: yield* DateTime.now,
          attemptID: providerRecovery.attemptID,
          reason: "new-input",
        })
        yield* SessionExecutionAttempt.providerSettledCurrent(providerRecovery.attemptID)
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now)
        const dispatchedAt = providerRecovery.dispatchedAt === undefined ? undefined : DateTime.toEpochMillis(providerRecovery.dispatchedAt)
        const stallTimeoutMs = (yield* harnessConfig()).providerStallTimeoutMs
        if (ProviderRecovery.stranded({ dispatchedAt, now: nowMs, stallTimeoutMs })) {
          const stranded = ModelV2.Ref.make({
            providerID: ProviderV2.ID.make(String(providerRecovery.model.providerID)),
            id: ModelV2.ID.make(String(providerRecovery.model.id)),
          })
          const recorded = yield* models.providerFailed(stranded, nowMs, "outage").pipe(Effect.orElseSucceed(() => false))
          yield* Log.event("session.provider.stranded", {
            "session.id": input.sessionID,
            "model.stranded": `${stranded.providerID}/${stranded.id}`,
            "model.stranded.recorded": recorded,
          })
        }
        const restartNudges = yield* deliverNudges(input.sessionID, handoff.agent, {
          type: "session-restarted",
          id: `restart-${input.sessionID}-${now}`,
        })
        hasSense = restartNudges > 0 || hasSense
      } else {
        yield* failInterruptedTools(input.sessionID)
      }
      yield* maintenance.markChangesIncomplete(input.sessionID)
      const entryHarness = yield* harnessConfig(handoff.agent as AgentV2.ID)
      const strictEffective = OfficerHarness.resolveStrict(
        entryHarness.strict,
        handoffResolution.defaults.strict,
        OfficerHarness.chainDeclared(handoff.strict, handoffResolution.defaults.strict),
      )
      if (!ShortChat.enabled(handoff.shortChat) && strictEffective.enabled === true) {
        const outcome = yield* runStrictDrain(
          input.sessionID,
          entryHarness,
          handoff,
          hasSteer ? "steer" : hasQueue ? "queue" : undefined,
          strictEffective,
        )
        if (outcome === "handled") return
      }
      const loggedStreaks = new Set<string>()
      let consecutiveEmpty = 0
      let announcedRecovered = false
      let textualNudged = false
      const finishRecovery = FinishRecovery.initialState()
      let truncationHalted = false
      let policyHalted = false
      const quality = Quality.initialState()
      const driveState = SessionDrive.initialState(DateTime.toEpochMillis(yield* DateTime.now))
      if (
        !ShortChat.enabled(handoff.shortChat) &&
        (handoff.quality ?? entryHarness.quality.enabled) &&
        !Object.values(entryHarness.quality.commands).some(Boolean) &&
        !provisionNudged.has(input.sessionID)
      ) {
        provisionNudged.add(input.sessionID)
        if (provisionNudged.size > 500) provisionNudged.clear()
        yield* deliverNudges(input.sessionID, handoff.agent, {
          type: "quality-unprovisioned",
          id: `quality-${input.sessionID}`,
          values: { QUALITY_PROVISION: QualityProvision.NUDGE },
        })
      }
      let promotion: SessionInput.Delivery | undefined = hasSteer ? "steer" : hasQueue ? "queue" : undefined
      let shouldRun = input.force || hasSteer || hasQueue || hasSense || providerRecovery !== undefined
      const alreadyExited =
        (yield* store.get(input.sessionID).pipe(Effect.orElseSucceed(() => undefined)))?.result !== undefined
      let exitedMidDrain = false
      let acceptedGoalExit = false
      let providerHalted = false
      let completedTurn = false
      const restUntil = (milliseconds: number, bound: "unattended" | "exit-required" = "unattended") =>
        Effect.gen(function* () {
          let remaining = milliseconds
          while (remaining > 0) {
            if (yield* feltPending(input.sessionID)) return "feeling" as const
            const pendingSteer = yield* SessionInput.hasPending(db, input.sessionID, "steer")
            const pendingQueue = pendingSteer ? false : yield* SessionInput.hasPending(db, input.sessionID, "queue")
            if (pendingSteer || pendingQueue) return "input" as const
            const awake = yield* store.get(input.sessionID).pipe(Effect.orElseSucceed(() => undefined))
            if (yield* heldOrPaused(input.sessionID)) return "stopped" as const
            const awakeOfficer = awake?.agent === undefined ? undefined : yield* agents.get(AgentV2.ID.make(awake.agent))
            const stillBound =
              bound === "unattended"
                ? SessionDrive.unattendedMode({
                    operationMode: AgentV2.operationModeOf(awakeOfficer),
                    sessionType: awake?.type,
                  })
                : awake?.result === undefined &&
                  !SessionDrive.mayEndWithoutExit({
                    shortChat: ShortChat.enabled((yield* effective.resolve(input.sessionID)).shortChat),
                    sessionType: awake?.type,
                    operationMode: AgentV2.operationModeOf(awakeOfficer),
                    exitReminders: awakeOfficer?.exitReminders,
                  })
            if (!stillBound) return "mode" as const
            const slice = Math.min(5_000, remaining)
            const woke = yield* Effect.race(
              Stream.unwrap(
                EventV2.subscribeBounded(
                  events,
                  SessionEvent.PromptAdmitted,
                  256,
                  (event) => event.data.sessionID === input.sessionID,
                ),
              ).pipe(
                Stream.runHead,
                Effect.as("input" as const),
                Effect.catchTag("EventV2.SubscriberOverflow", () => Effect.never),
              ),
              feltWithin(input.sessionID, slice).pipe(Effect.map((felt) => (felt ? ("feeling" as const) : ("slept" as const)))),
            )
            if (woke !== "slept") return woke
            remaining -= slice
          }
          return "slept" as const
        })
      const leftMidReply = CutReply.abandoned(yield* getContext(input.sessionID), CUT_REPLY_TAIL)
      if (leftMidReply !== undefined) {
        yield* Log.event("session.reply.abandoned.continue", { "session.id": input.sessionID })
        yield* deliverNudges(input.sessionID, handoff.agent, {
          type: "cut-reply",
          id: `${input.sessionID}:abandoned:${leftMidReply.length}:${leftMidReply.slice(-24)}`,
          values: { CUT_REPLY: interruptedReplyMessage(leftMidReply) },
        })
      }
      while (shouldRun) {
        let needsContinuation = true
        let step = 1
        let brokenResponseAttempts = 0
        while (needsContinuation) {
          if (nudgeStops.has(input.sessionID)) {
            needsContinuation = false
            shouldRun = false
            break
          }
          if ((yield* SessionInput.settlePassiveInputs(db, events, input.sessionID)) === "human") return
          if (yield* heldOrPaused(input.sessionID)) return
          if (completedTurn) {
            yield* flushDriveState(input.sessionID)
            yield* SessionExecutionAttempt.advanceCurrent("drain", "mark")
            yield* SessionExecutionAttempt.cooperateCurrent()
          }
          yield* consumeManualCompaction(input.sessionID)
          const harness = yield* harnessConfig(handoff.agent as AgentV2.ID)
          if (SessionCompaction.dueByToolCalls(yield* getContext(input.sessionID), harness.compaction.settings.everyToolCalls))
            yield* runManualCompaction(input.sessionID, harness.compaction, { replaceAll: true }).pipe(
              Effect.catchCause((cause) =>
                Log.event("session.compaction.periodic.failed", {
                  "session.id": input.sessionID,
                  "session.cause": Log.fault(cause),
                }),
              ),
            )
          const qualityOn = !ShortChat.enabled(handoff.shortChat) && (handoff.quality ?? harness.quality.enabled)
          yield* awaitVoice(input.sessionID, handoff.agent)
          const result = yield* runTurn(input.sessionID, harness, promotion, step).pipe(
            Effect.ensuring(Effect.sync(() => liveTurnTimings.delete(input.sessionID))),
          )
          completedTurn = true
          if (yield* heldOrPaused(input.sessionID)) return
          needsContinuation = result.needsContinuation
          if (result.policyHalted) {
            policyHalted = true
            needsContinuation = false
            break
          }
          step = result.step + 1
          const queuedAtBoundary = yield* SessionInput.hasPending(db, input.sessionID, "queue")
          promotion = queuedAtBoundary ? "queue" : "steer"
          if (queuedAtBoundary) needsContinuation = true
          if (result.providerFailed) {
            needsContinuation = true
            continue
          }
          if (result.providerHalted) {
            providerHalted = true
            needsContinuation = false
            yield* Log.event("session.provider.halted", { "session.id": input.sessionID })
            break
          }
          if (!alreadyExited) {
            const latest = yield* store.get(input.sessionID).pipe(Effect.orElseSucceed(() => undefined))
            if (latest?.result !== undefined) {
              exitedMidDrain = true
              yield* Log.event("session.drain.exit", {
                "session.id": input.sessionID,
                step,
              })
              break
            }
          }
          if (result.brokenResponse) {
            brokenResponseAttempts++
            const delay = ProviderRetry.retryDelayMs(brokenResponseAttempts)
            yield* events
              .publish(SessionStatusEvent.Status, {
                sessionID: input.sessionID,
                status: {
                  type: "retry",
                  attempt: brokenResponseAttempts + 1,
                  message: "The model reply ended early. NovaClaw kept the usable part and is reconnecting…",
                  next: Date.now() + delay,
                },
              })
              .pipe(Effect.ignore)
            yield* Effect.sleep(Duration.millis(delay))
            needsContinuation = true
            continue
          }
          brokenResponseAttempts = 0
          if (result.cutReply !== undefined) {
            yield* Log.event("session.reply.cut.continue", { "session.id": input.sessionID, step })
            yield* deliverNudges(input.sessionID, handoff.agent, {
              type: "cut-reply",
              id: `${input.sessionID}:${step}:interrupted`,
              values: { CUT_REPLY: interruptedReplyMessage(result.cutReply) },
            })
            needsContinuation = true
          }
          const truncation = FinishRecovery.decide(result.finish, result.needsContinuation, finishRecovery)
          if (
            truncation.kind === "continue" &&
            !ShortChat.enabled((yield* effective.resolve(input.sessionID)).shortChat)
          ) {
            yield* Log.event("session.finish.recover", {
              "session.id": input.sessionID,
              step,
              recoveries: finishRecovery.recoveries,
            })
            const finishing = yield* deliverNudges(input.sessionID, handoff.agent, {
              type: "cut-reply",
              id: `${input.sessionID}:${step}:${finishRecovery.recoveries}`,
              values: { CUT_REPLY: truncation.message },
            })
            if (finishing > 0) {
              needsContinuation = true
              continue
            }
          }
          if (truncation.kind === "stop") {
            yield* Log.event("session.finish.recover.paused", {
              "session.id": input.sessionID,
              step,
            })
            yield* Effect.gen(function* () {
              yield* events.publish(SessionEvent.Synthetic, {
                sessionID: input.sessionID,
                messageID: SessionMessage.ID.create(),
                timestamp: yield* DateTime.now,
                text: truncation.notice,
              })
            }).pipe(Effect.ignore)
            truncationHalted = true
            break
          }
          const context = yield* getContext(input.sessionID)
          const spoken = spokenReply(context)
          if (spoken !== undefined)
            yield* noteEmotion({ sessionID: input.sessionID, agent: handoff.agent, prefix: result.prefix, ...spoken })
          const callsSinceLastUser = toolCallsSinceLastUser(context, result.toolSideEffects)
          const exitRequest = FinishAudit.exitRequest(context)
          if (exitRequest !== undefined) {
            const runningShells = yield* BashJobs.listRunning(db, [input.sessionID])
            if (runningShells.length > 0) {
              yield* Log.event("session.finish.shells.restart", {
                "session.id": input.sessionID,
                "session.shells.running": runningShells.length,
              })
              const told = yield* deliverNudges(input.sessionID, handoff.agent, {
                type: "unfinished-shell",
                id: `${input.sessionID}:${exitRequest.messageID}`,
                values: { UNFINISHED_SHELLS: UnfinishedShells.exitNudge(runningShells) },
              })
              if (told > 0) {
                needsContinuation = true
                continue
              }
            }
            const goal = yield* exitGoal(input.sessionID)
            const audit = yield* inTurnPhase(
              input.sessionID,
              "exit-review",
              auditExit(input.sessionID, result.prefix, exitRequest, goal),
            ).pipe(
              Effect.catchCause((cause) =>
                Log.event("session.finish.audit.failed", {
                  "session.id": input.sessionID,
                  "session.cause": Log.fault(cause),
                }).pipe(Effect.as("unknown" as const)),
              ),
            )
            yield* Log.event("session.finish.audit", {
              "session.id": input.sessionID,
              "session.finish.audit.yes": audit === "yes",
              "session.finish.audit.no": audit === "no",
              "session.finish.audit.unknown": audit === "unknown",
            })
            if (audit === "yes") {
              yield* events.publish(SessionEvent.ExitAccepted, {
                sessionID: input.sessionID,
                messageID: exitRequest.messageID,
                timestamp: yield* DateTime.now,
                result: exitRequest.result,
              })
              if (spoken === undefined)
                yield* noteEmotion({
                  sessionID: input.sessionID,
                  agent: handoff.agent,
                  prefix: result.prefix,
                  messageID: exitRequest.messageID,
                  reply: exitRequest.result,
                })
              const completionTarget = yield* store.get(input.sessionID).pipe(Effect.orElseSucceed(() => undefined))
              const completionOfficer =
                completionTarget?.agent === undefined
                  ? undefined
                  : yield* agents.get(AgentV2.ID.make(completionTarget.agent))
              if (
                SessionDrive.unattendedMode({
                  operationMode: AgentV2.operationModeOf(completionOfficer),
                  sessionType: completionTarget?.type,
                })
              ) {
                acceptedGoalExit = true
                needsContinuation = false
                break
              }
              yield* events.publish(SessionEvent.Completed, {
                sessionID: input.sessionID,
                timestamp: yield* DateTime.now,
                result: exitRequest.result,
              })
              exitedMidDrain = true
              yield* Log.event("session.drain.exit", { "session.id": input.sessionID, step })
              break
            }
            const sentBack = yield* deliverNudges(input.sessionID, handoff.agent, {
              type: "finish-audit",
              id: `${input.sessionID}:${exitRequest.messageID}:${step}`,
              values: { FINISH_AUDIT: audit === "no" ? FinishAudit.CONTINUE_NUDGE : FinishAudit.UNREVIEWED },
            })
            needsContinuation = sentBack > 0
            if (needsContinuation) continue
            break
          }
          if (harness.drives.set && !setRequests.has(input.sessionID)) {
            const firstText = lastRealUserText(context)
            if (firstText !== undefined)
              setRequests.set(input.sessionID, {
                asked: UnfinishedSet.asksForSet(firstText),
                ...(UnfinishedSet.requestedLimit(firstText) === undefined
                  ? {}
                  : { limit: UnfinishedSet.requestedLimit(firstText) }),
                named: UnfinishedSet.requestedNames(firstText),
              })
            yield* flushDriveState(input.sessionID)
          }
          if (result.needsContinuation) {
            consecutiveEmpty = 0
            const looping = detectDoomLoop(callsSinceLastUser)
            if (looping !== undefined) {
              yield* deliverNudges(input.sessionID, handoff.agent, {
                type: "repeated-tool",
                id: `doom-${input.sessionID}-${looping.name}\x00${looping.input}`,
                name: looping.name,
                input: looping.input,
                count: DOOM_LOOP_THRESHOLD,
                kind: "identical",
              })
            }
            const streak = detectFailureStreak(callsSinceLastUser)
            if (streak !== undefined) {
              if (!loggedStreaks.has(streak.target)) {
                loggedStreaks.add(streak.target)
                yield* Log.event("session.doom.streak.detected", {
                  "session.id": input.sessionID,
                  "session.tool": streak.name,
                  "session.target": streak.target,
                  count: streak.count,
                })
              }
              yield* deliverNudges(input.sessionID, handoff.agent, {
                type: "repeated-tool",
                id: `streak-${input.sessionID}-${streak.target}`,
                name: streak.name,
                input: streak.target,
                count: streak.count,
                kind: "failure",
              })
            }
            if (qualityOn)
              for (const check of Quality.dueMidLoop(harness.quality, quality, Quality.writeTargets(context)))
                yield* runQualityCheck(input.sessionID, handoff.agent, harness.shell, check).pipe(
                  Effect.catchCause((cause) =>
                    Log.event("session.quality.check.errored", {
                      "session.id": input.sessionID,
                      "session.cause": Log.fault(cause),
                    }),
                  ),
                )
          } else {
            const finishCalls = callsSinceLastUser.length
            const finishEmpty = (result.emptyResponse && finishCalls > 0) || isEmptyAssistantTurn(context)
            const toolHorizon = result.offeredTools.length > 0
            const unanswered = toolHorizon && !announcedRecovered ? unansweredReply(context) : undefined
            yield* Log.event("session.finish.arm", {
              "session.id": input.sessionID,
              "session.finish.empty": finishEmpty,
              "session.finish.announced": unanswered !== undefined,
              "session.finish.tools": toolHorizon,
              "session.finish.calls": finishCalls,
            })
            if (finishEmpty && !Reaction.answersLikeNote(context)) {
              consecutiveEmpty++
              if (consecutiveEmpty === 1) {
                yield* Log.event("session.turn.empty.recovered", { "session.id": input.sessionID })
                if (ShortChat.enabled((yield* effective.resolve(input.sessionID)).shortChat)) needsContinuation = true
                else if (
                  (yield* deliverNudges(input.sessionID, handoff.agent, {
                    type: "empty-turn",
                    id: `empty-${input.sessionID}-${consecutiveEmpty}`,
                    count: 1,
                  })) === 0
                )
                  needsContinuation = true
              } else {
                yield* Log.event("session.turn.empty.paused", { "session.id": input.sessionID })
                if (consecutiveEmpty === 2)
                  yield* noticeNudges(input.sessionID, handoff.agent, {
                    type: "empty-turn",
                    id: `empty-${input.sessionID}-${consecutiveEmpty}`,
                    count: 2,
                  })
              }
            } else if (
              unanswered !== undefined &&
              (yield* deliverNudges(input.sessionID, handoff.agent, {
                type: "announced-tool",
                id: `announced-${input.sessionID}`,
                text: unanswered,
              })) > 0
            ) {
              announcedRecovered = true
              consecutiveEmpty = 0
              yield* Log.event("session.turn.announced.recovered", { "session.id": input.sessionID })
            } else {
              consecutiveEmpty = 0
              const finalText = lastAssistantText(context)
              if (!textualNudged && toolHorizon) {
                const attempted = TextualCall.detect(finalText, result.offeredTools)
                if (attempted) {
                  textualNudged = true
                  yield* Log.event("session.tool.textual.recovered", {
                    "session.id": input.sessionID,
                    "session.tool.tell": attempted.tell,
                    "session.tool.detail": attempted.detail,
                  })
                  yield* deliverNudges(input.sessionID, handoff.agent, {
                    type: "textual-call",
                    id: `textual-${input.sessionID}-${attempted.tell}`,
                    values: { TEXTUAL_CALL: TextualCall.recoveryMessage(attempted) },
                  })
                }
              }
              const realUserText = lastRealUserText(context)
              if (harness.drives.set && !setRequests.has(input.sessionID) && realUserText !== undefined)
                setRequests.set(input.sessionID, {
                  asked: UnfinishedSet.asksForSet(realUserText),
                  ...(UnfinishedSet.requestedLimit(realUserText) === undefined
                    ? {}
                    : { limit: UnfinishedSet.requestedLimit(realUserText) }),
                  named: UnfinishedSet.requestedNames(realUserText),
                })
              if (harness.drives.set) yield* flushDriveState(input.sessionID)
              const setRequest = setRequests.get(input.sessionID)
              const askedForSet = setRequest?.asked ?? false
              if (harness.drives.set)
                yield* Log.event("session.finish.set.branch", {
                  "session.id": input.sessionID,
                  "session.set.asked": askedForSet,
                  "session.set.calls": finishCalls,
                })
              const readsThisTurn = askedForSet
                ? callsSinceLastUser.flatMap((call) => {
                    if (call.name !== "read") return []
                    try {
                      const parsed: unknown = JSON.parse(call.input)
                      const path =
                        typeof parsed === "object" && parsed !== null && "path" in parsed
                          ? String((parsed as { readonly path?: unknown }).path ?? "")
                          : ""
                      return path.length > 0 ? [{ path, failed: call.failed }] : []
                    } catch {
                      return []
                    }
                  })
                : []
              const openedThisTurn = readsThisTurn.filter((read) => !read.failed).map((read) => read.path)
              if (askedForSet && harness.drives.set) {
                const opened = setOpened.get(input.sessionID) ?? new Set<string>()
                for (const name of openedThisTurn) opened.add(name)
                setOpened.set(input.sessionID, opened)
                const attempted = setAttempted.get(input.sessionID) ?? new Set<string>()
                for (const read of readsThisTurn) attempted.add(read.path)
                setAttempted.set(input.sessionID, attempted)
                yield* flushDriveState(input.sessionID)
                const setDir = UnfinishedSet.resolveSetDirectory(location.directory, [...attempted])
                const listing = yield* Effect.promise(() =>
                  ProjectGrounding.readListing(setDir, UnfinishedSet.MAX_ENUMERATED_SET),
                )
                const allNames = (listing?.entries ?? []).filter((entry) => !entry.directory).map((entry) => entry.name)
                const requested = setRequest?.limit
                const setCoverage = {
                  available: UnfinishedSet.scopeAvailable({
                    listing: allNames,
                    named: setRequest?.named ?? [],
                    limit: requested,
                  }),
                  opened: [...opened],
                }
                yield* Log.event("session.finish.set.considered", {
                  "session.id": input.sessionID,
                  "session.set.available": setCoverage.available.length,
                  "session.set.opened": setCoverage.opened.length,
                  "session.set.rounds": 0,
                })
                const barrenState = setBarrenBySession.get(input.sessionID) ?? { barren: 0, lastOpened: 0 }
                barrenState.barren = setCoverage.opened.length > barrenState.lastOpened ? 0 : barrenState.barren + 1
                barrenState.lastOpened = Math.max(barrenState.lastOpened, setCoverage.opened.length)
                setBarrenBySession.set(input.sessionID, barrenState)
                yield* flushDriveState(input.sessionID)
              }
              if (qualityOn)
                for (const check of Quality.dueTurnEnd(harness.quality, quality))
                  yield* runQualityCheck(input.sessionID, handoff.agent, harness.shell, check).pipe(
                    Effect.catchCause((cause) =>
                      Log.event("session.quality.check.errored", {
                        "session.id": input.sessionID,
                        "session.cause": Log.fault(cause),
                      }),
                    ),
                  )
            }
            const queuedAfterChecks = yield* SessionInput.hasPending(db, input.sessionID, "queue")
            if (queuedAfterChecks) {
              needsContinuation = true
              promotion = "queue"
            } else if (!needsContinuation) {
              needsContinuation =
                (yield* SessionInput.hasPending(db, input.sessionID, "steer")) || (yield* feltPending(input.sessionID))
            }
          }
        }
        const nudgeStop = nudgeStops.delete(input.sessionID)
        if (exitedMidDrain || truncationHalted || policyHalted || providerHalted || nudgeStop) break
        shouldRun = yield* SessionInput.hasPending(db, input.sessionID, "queue")
        promotion = shouldRun ? "queue" : undefined
        if (!shouldRun) {
          let unprompted = false
          const driveConfig = yield* effective.resolve(input.sessionID)
          if (ShortChat.enabled(driveConfig.shortChat)) break
          const latest = yield* store.get(input.sessionID).pipe(Effect.orElseSucceed(() => undefined))
          const goalEntry = yield* components.get({ sessionID: input.sessionID, kind: "goal" }).pipe(
            Effect.catch((error: unknown) =>
              Log.event("session.drive.goal.unavailable", {
                "session.id": input.sessionID,
                "session.cause": Log.fault(error),
              }).pipe(Effect.as(undefined)),
            ),
          )
          const planEntries = yield* components.list({ sessionID: input.sessionID, kind: "plan" }).pipe(
            Effect.catch((error: unknown) =>
              Log.event("session.drive.plan.unavailable", {
                "session.id": input.sessionID,
                "session.cause": Log.fault(error),
              }).pipe(Effect.as([])),
            ),
          )
          const officer = latest?.agent === undefined ? undefined : yield* agents.get(AgentV2.ID.make(latest.agent))
          const officerGoal = officer?.goal
          const held = (yield* Restraint.of(db, input.sessionID)).held
          const decision = SessionDrive.decide(
            latest,
            driveState,
            DateTime.toEpochMillis(yield* DateTime.now),
            {
              acceptedExit: acceptedGoalExit,
              goal: SessionDrive.assignedGoal({ officerGoal, component: goalEntry?.value }),
              steps: planEntries.map((entry) => {
                const value = entry.value as SessionComponentRegistry.PlanStep
                return { text: value.text, status: value.status, verdict: value.verdict }
              }),
            },
            {
              operationMode: AgentV2.operationModeOf(officer),
              exitReminders: officer?.exitReminders,
              toolsAsViscerals: toolsAsViscerals(officer),
              held,
            },
          )
          const carryOn = decision.kind === "sleep" && !held ? SessionDrive.insteadOfWaiting(officer) : undefined
          if (carryOn !== undefined) {
            const carried = yield* carryOnInstead(input.sessionID, latest?.agent, carryOn)
            driveState.rounds = 0
            driveState.stagnantRounds = 0
            acceptedGoalExit = false
            yield* Log.event(carried ? "session.drive.nowait" : "session.drive.selfpaced", {
              "session.id": input.sessionID,
            })
            shouldRun = true
            promotion = carried ? "steer" : undefined
          } else if (decision.kind === "sleep") {
            const heartbeatMinutes = officer?.runtimeHeartbeatMinutes ?? OwnedRuntimeContext.DEFAULT_HEARTBEAT_MINUTES
            const ownedRuntime = yield* OwnedRuntimeContext.observe({
              db,
              sessionID: input.sessionID,
              heartbeatMinutes,
            })
            const sleepMilliseconds = OwnedRuntimeContext.sleepMilliseconds({
              ordinaryMilliseconds: decision.milliseconds,
              heartbeatMinutes,
              observation: ownedRuntime,
            })
            const next = Date.now() + sleepMilliseconds
            yield* events
              .publish(SessionStatusEvent.Status, {
                sessionID: input.sessionID,
                status: {
                  type: "waiting",
                  message: WAITING_FOR_INPUT,
                  next,
                },
              })
              .pipe(Effect.ignore)
            yield* Log.event("session.drive.sleep", {
              "session.id": input.sessionID,
              milliseconds: sleepMilliseconds,
            })
            const rested = yield* restUntil(sleepMilliseconds)
            if (rested === "stopped") return
            const wokeForInput = rested === "input"
            const wokeForMode = rested === "mode"
            const wokeForFeeling = rested === "feeling"
            driveState.rounds = 0
            driveState.stagnantRounds = 0
            acceptedGoalExit = false
            if (wokeForMode) {
              yield* Log.event("session.drive.modechanged", { "session.id": input.sessionID })
              break
            }
            if (wokeForFeeling) {
              yield* Log.event("session.drive.felt", { "session.id": input.sessionID })
              shouldRun = true
              promotion = undefined
            } else if (wokeForInput) {
              const pendingSteer = yield* SessionInput.hasPending(db, input.sessionID, "steer")
              shouldRun = pendingSteer || (yield* SessionInput.hasPending(db, input.sessionID, "queue"))
              promotion = shouldRun ? (pendingSteer ? "steer" : "queue") : undefined
            } else {
              shouldRun = (yield* driveNudge(input.sessionID, latest?.agent, decision.message)) > 0
              promotion = shouldRun ? "steer" : undefined
              if (!shouldRun) {
                unprompted = true
                yield* Log.event("session.drive.unprompted", { "session.id": input.sessionID })
              }
            }
          }
          if (decision.kind === "continue") {
            driveState.rounds++
            yield* Log.event("session.drive.continue", {
              "session.id": input.sessionID,
              round: driveState.rounds,
            })
            shouldRun = (yield* driveNudge(input.sessionID, latest?.agent, decision.message)) > 0
            promotion = shouldRun ? "steer" : undefined
            if (!shouldRun) {
              unprompted = true
              yield* Log.event("session.drive.unprompted", { "session.id": input.sessionID })
            }
          }
          const notWaiting = !shouldRun && unprompted ? SessionDrive.insteadOfWaiting(officer) : undefined
          if (notWaiting !== undefined) {
            const carried = yield* carryOnInstead(input.sessionID, latest?.agent, notWaiting)
            driveState.rounds = 0
            driveState.stagnantRounds = 0
            yield* Log.event(carried ? "session.drive.nowait" : "session.drive.selfpaced", {
              "session.id": input.sessionID,
            })
            shouldRun = true
            promotion = carried ? "steer" : undefined
          }
          if (!shouldRun && unprompted) {
            yield* events
              .publish(SessionStatusEvent.Status, {
                sessionID: input.sessionID,
                status: { type: "idle" },
              })
              .pipe(Effect.ignore)
            yield* Log.event("session.drive.parked", { "session.id": input.sessionID })
            while (!shouldRun) {
              const parked = yield* restUntil(Number.POSITIVE_INFINITY, "exit-required")
              if (parked === "stopped") return
              if (parked === "mode") break
              if (parked === "feeling") {
                shouldRun = true
                promotion = undefined
              } else {
                const pendingSteer = yield* SessionInput.hasPending(db, input.sessionID, "steer")
                shouldRun = pendingSteer || (yield* SessionInput.hasPending(db, input.sessionID, "queue"))
                promotion = shouldRun ? (pendingSteer ? "steer" : "queue") : undefined
              }
            }
          }
        }
      }
      const settled = yield* store.get(input.sessionID).pipe(Effect.orElseSucceed(() => undefined))
      if (settled?.result !== undefined || ShortChat.enabled((yield* effective.resolve(input.sessionID)).shortChat))
        yield* events
          .publish(SessionStatusEvent.Status, {
            sessionID: input.sessionID,
            status: { type: settled?.result === undefined ? "idle" : "exited" },
          })
          .pipe(Effect.ignore)
      yield* maintenance.postRun(input.sessionID)
    })

    const run = Effect.fn("SessionRunner.run")(
      (input: { readonly sessionID: SessionSchema.ID; readonly force: boolean }) =>
        Effect.gen(function* () {
          if (yield* officerPaused(input.sessionID)) return
          return yield* driveState.withSession(
            input.sessionID,
            sessionMapRetention.withSession(input.sessionID, runBody(input)),
          )
        }),
    )

    return Service.of({
      run,
    })
  }),
)

export const defaultLayer = layer

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [
    EventV2.node,
    llmClient,
    AgentV2.node,
    NovaGarb.node,
    SettingsConfigStore.node,
    ToolRegistry.node,
    ToolCatalogueGuidance.node,
    SessionRunnerModel.node,
    ModelRouteProfileStore.node,
    SessionMaintenance.node,
    SessionStore.node,
    SessionEffectiveConfig.node,
    Location.node,
    SystemContextRegistry.node,
    ReferenceGuidance.node,
    AdhocGuidance.node,
    Config.node,
    Snapshot.node,
    SessionScheduler.node,
    SessionCompactionRequest.node,
    Database.node,
    AppProcess.node,
    SessionDriveState.node,
    MessengerStore.node,
    Offline.node,
    PluginV2.node,
    SessionComponentRegistry.node,
    NudgeService.node,
    AgentConfigStore.node,
    ResourcePressureContext.node,
  ],
})