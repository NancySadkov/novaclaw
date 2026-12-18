import { readFileSync } from "node:fs"
import { Clock, Deferred, Effect, Fiber, Layer, Ref, Schema, Stream } from "effect"
import { LLMClient, LLMEvent, Model, type LLMClientShape, type LLMError, type LLMRequest } from "@novaclaw/llm"
import { runBounded } from "./bounded"
import { subscribeNow } from "./events"
import { asc, desc, eq } from "drizzle-orm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { Database } from "@novaclaw/core/database/database"
import { makeLocationNode } from "@novaclaw/core/effect/app-node"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNodePlatform } from "@novaclaw/core/effect/app-node-platform"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { EventTable } from "@novaclaw/core/event/sql"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { AbsolutePath, RelativePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionEvent } from "@novaclaw/core/session/event"
import { Snapshot } from "@novaclaw/core/snapshot"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionRunCoordinator } from "@novaclaw/core/session/run-coordinator"
import { SessionRunner } from "@novaclaw/core/session/runner"
import * as SessionRunnerLLM from "@novaclaw/core/session/runner/llm"
import { FinishAudit } from "@novaclaw/core/session/runner/finish-audit"
import { SessionMaintenance } from "@novaclaw/core/session/runner/maintenance"
import { SessionRunnerModel } from "@novaclaw/core/session/runner/model"
import { ContinuationProbe } from "@novaclaw/core/session/runner/continuation-probe"
import { ProviderRecovery } from "@novaclaw/core/session/runner/provider-recovery"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { SessionComponentRegistry } from "@novaclaw/core/session/component-registry"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { ExitTool } from "@novaclaw/core/tool/exit"
import { ToolPolicy } from "@novaclaw/core/tool-policy"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { ApplicationTools } from "@novaclaw/core/tool/application-tools"
import { AgentV2 } from "@novaclaw/core/agent"
import { SessionNotice } from "@novaclaw/core/session/notice"
import type { ModelV2 } from "@novaclaw/core/model"
import { Config } from "@novaclaw/core/config"
import { ConfigCompaction } from "@novaclaw/core/config/compaction"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { Nudge } from "@novaclaw/core/nudge"
import { ConfigProviderConnection } from "@novaclaw/core/config/provider-connection"
import { Tool } from "@novaclaw/core/tool/tool"
import {
  SessionCompactionTable,
  SessionInputTable,
  SessionMessageTable,
  SessionTable,
} from "@novaclaw/core/session/sql"
import { SessionHistory } from "@novaclaw/core/session/history"
import { isSteerText, isSpokenAutomated } from "@novaclaw/core/session/steer-provenance"
import { SessionStore } from "@novaclaw/core/session/store"
import { SystemContext } from "@novaclaw/core/system-context"
import { SystemContextRegistry } from "@novaclaw/core/system-context/registry"
import { ReferenceGuidance } from "@novaclaw/core/reference/guidance"
import { Location } from "@novaclaw/core/location"
import { PluginV2 } from "@novaclaw/core/plugin"
import { Global } from "@novaclaw/core/global"

export type ScriptedTurn = LLMEvent[] | Stream.Stream<LLMEvent, LLMError>

export interface RunnerScript {
  turns?: ScriptedTurn[]
  providerConnection?: ConfigProviderConnection.Info
  withReadTool?: boolean
  withExitTool?: boolean
  providerRecoveryStore?: boolean
  maintenanceTurns?: LLMEvent[][]
  utilityTurns?: LLMEvent[][]
  toolSummaryTurns?: LLMEvent[][]
  directory?: AbsolutePath
  dataRoot?: string
  snapshotFiles?: readonly string[]
  policies?: readonly ToolPolicy.Provider[]
  workingFolderReminder?: boolean
  toolClock?: boolean
}

const OUT_OF_BAND: ReadonlyArray<{ readonly channel: "maintenance" | "utility"; readonly marker: string }> = []

const COMPACTION_SUMMARY_MARKER = "anchored summary"

const FINISH_AUDIT_MARKER = FinishAudit.REVIEW_MARKER

const NUDGE_JUDGE_MARKERS = ["Given the above, answer exactly", "Given the above, generate a prompt", "Pause. How perplexed are you"]

export const SYSTEM_CONTEXT_REMOVED_MESSAGE = "System context source removed: test/harness-context"

export interface Latch {
  readonly promise: Promise<void>
  readonly open: () => void
}

export const makeLatch = (): Latch => {
  let open!: () => void
  const promise = new Promise<void>((resolve) => {
    open = resolve
  })
  return { promise, open }
}

export const HARNESS_SESSION = SessionV2.ID.make("ses_harness")

function assertIsolationHolds() {
  const db = process.env["NOVACLAW_DB"]
  if (db !== ":memory:") {
    throw new Error(
      `runner-harness requires NOVACLAW_DB=":memory:" for per-test isolation, got ${JSON.stringify(db)}. ` +
        `Every harness seeds the same session id (${HARNESS_SESSION}); on a shared file database they ` +
        `would share one row. Set it in packages/core/test/preload.ts, or give each harness its own id.`,
    )
  }
}

export const quietNudges = (): ConfigAgent.Info["nudges"] =>
  Schema.decodeUnknownSync(ConfigAgent.Info)({
    nudges: Nudge.defaults().map((nudge) => (nudge.id === Nudge.WORKING_FOLDER_ID ? { ...nudge, enabled: false } : nudge)),
  }).nudges

export const novaLayers = (...layers: readonly unknown[]): ConfigAgent.Info[] => [
  new ConfigAgent.Info({ nudges: quietNudges() }),
  ...layers.map((layer) => Schema.decodeUnknownSync(ConfigAgent.Info)(layer)),
]

export function makeRunnerHarness(script: RunnerScript = {}) {
  assertIsolationHolds()
  const directory = script.directory ?? AbsolutePath.make("/project")
  const requests: LLMRequest[] = []
  const maintenanceRequests: LLMRequest[] = []
  const utilityRequests: LLMRequest[] = []
  const toolSummaryRequests: LLMRequest[] = []
  const controls = {
    systemBaseline: "Initial context",
    systemRemoved: false,
    systemUnavailable: false,
    toolGate: undefined as Latch | undefined,
    toolsStarted: undefined as Latch | undefined,
    toolsReady: 1,
    currentModel: undefined as Model | undefined,
    modelResolveHook: undefined as Effect.Effect<void> | undefined,
    modelResolveFailure: undefined as SessionRunnerModel.Error | undefined,
    modelTaxonomy: undefined as ModelV2.Taxonomy | undefined,
    streamGate: undefined as Latch | undefined,
    streamStarted: undefined as Latch | undefined,
    streamFailure: undefined as LLMError | undefined,
    providerFaults: [] as ProviderRecovery.Fault[],
    summaryGate: undefined as Latch | undefined,
    summaryStarted: undefined as Latch | undefined,
    systemLoadHook: undefined as Effect.Effect<void> | undefined,
    compactionBuffer: 3_000,
    compactionKeepTokens: 1_000,
    harnessDrives: undefined as { set?: boolean; children?: boolean } | undefined,
  }
  const toolState = { active: 0, maxActive: 0 }
  const authorizations: Tool.Context[] = []
  const turns: ScriptedTurn[] = [...(script.turns ?? [])]
  if (turns.some((turn) => Array.isArray(turn) && ContinuationProbe.carriesOn(turn.flatMap((event) => (LLMEvent.is.textDelta(event) ? [event.text] : [])).join(""))))
    throw new Error("a continuation-probe reply is scripted in turns: the probe asks without a system prompt, so its reply belongs in utilityTurns")
  const maintenanceTurns = [...(script.maintenanceTurns ?? [])]
  const utilityTurns = [...(script.utilityTurns ?? [])]
  const toolSummaryTurns = [...(script.toolSummaryTurns ?? [])]
  const executions: string[] = []

  const model = Model.make({ id: "harness-model", provider: "harness", route: OpenAIChat.route })
  const replacementModel = Model.make({ id: "replacement", provider: "harness", route: OpenAIChat.route })
  const makeModel = (id: string, limits: { context: number; output: number }) =>
    Model.make({ id, provider: "harness", route: OpenAIChat.route.with({ limits }) })

  const clientLayer = Layer.succeed(
    LLMClient.Service,
    LLMClient.Service.of({
      prepare: () => Effect.die("the harness has no prepare path — a test that needs one should say so"),
      stream: ((request: LLMRequest) => {
        const parts = request.system ?? []
        const isSummary = (request.messages ?? []).some((message) =>
          (message.content as ReadonlyArray<{ type: string; text?: string }> | undefined)?.some(
            (content) => content.type === "text" && (content.text ?? "").includes(COMPACTION_SUMMARY_MARKER),
          ),
        )
        const isToolSummary = (request.messages ?? []).some((message) =>
          (message.content as ReadonlyArray<{ type: string; text?: string }> | undefined)?.some(
            (content) =>
              content.type === "text" &&
              (content.text ?? "").includes("tool output being summarized") &&
              (content.text ?? "").includes("<tool-output>"),
          ),
        )
        if (isToolSummary) {
          toolSummaryRequests.push(request)
          return Stream.fromIterable(toolSummaryTurns.shift() ?? [])
        }
        const isFinishAudit = (request.messages ?? []).some((message) =>
          (message.content as ReadonlyArray<{ type: string; text?: string }> | undefined)?.some(
            (content) => content.type === "text" && (content.text ?? "").startsWith(FINISH_AUDIT_MARKER),
          ),
        )
        const lastText = (
          (request.messages?.findLast((message) => message.role === "user")?.content as
            | ReadonlyArray<{ type: string; text?: string }>
            | undefined) ?? []
        )
          .map((content) => (content.type === "text" ? (content.text ?? "") : ""))
          .join("")
        if (isFinishAudit || NUDGE_JUDGE_MARKERS.some((marker) => lastText.startsWith(marker))) {
          utilityRequests.push(request)
          return Stream.fromIterable(utilityTurns.shift() ?? [])
        }
        if (parts.length === 0 || isSummary) {
          if (!isSummary) {
            utilityRequests.push(request)
            return Stream.fromIterable(utilityTurns.shift() ?? [])
          }
          requests.push(request)
          const summaryTurn = turns.shift()
          const summaryBody: Stream.Stream<LLMEvent, LLMError> = Array.isArray(summaryTurn)
            ? Stream.fromIterable(summaryTurn)
            : (summaryTurn ?? Stream.fromIterable([]))
          const summaryStarted = controls.summaryStarted
          const summaryGate = controls.summaryGate
          if (!summaryStarted && !summaryGate) return summaryBody
          return Stream.unwrap(
            Effect.gen(function* () {
              if (summaryStarted) summaryStarted.open()
              if (summaryGate) yield* Effect.promise(() => summaryGate.promise)
              return summaryBody
            }),
          )
        }
        const system = JSON.stringify(parts)
        const channel = OUT_OF_BAND.find((entry) => system.includes(entry.marker))?.channel
        if (channel === "maintenance") {
          maintenanceRequests.push(request)
          return Stream.fromIterable(maintenanceTurns.shift() ?? [])
        }
        if (channel === "utility") {
          utilityRequests.push(request)
          return Stream.fromIterable(utilityTurns.shift() ?? [])
        }
        requests.push(request)
        const gate = controls.streamGate
        const started = controls.streamStarted
        const failure = controls.streamFailure
        if (gate || started || failure) {
          const scripted = turns.shift()
          const body: Stream.Stream<LLMEvent, LLMError> = failure
            ? Stream.fail(failure)
            : Array.isArray(scripted)
              ? Stream.fromIterable(scripted)
              : (scripted ?? Stream.fromIterable([]))
          return Stream.unwrap(
            Effect.gen(function* () {
              if (started) started.open()
              if (gate) yield* Effect.promise(() => gate.promise)
              return body
            }),
          )
        }
        const next = turns.shift()
        return Array.isArray(next) ? Stream.fromIterable(next) : (next ?? Stream.fromIterable([]))
      }) as unknown as LLMClientShape["stream"],
      generate: () => Effect.die("the harness has no non-streaming path — a test that needs one should say so"),
    }),
  )

  const echo = Layer.effectDiscard(
    ToolRegistry.Service.use((registry) =>
      registry.register({
        echo: Tool.make({
          description: "Echo text",
          input: Schema.Struct({ text: Schema.String }),
          output: Schema.Struct({ text: Schema.String }),
          toModelOutput: ({ output }) => [{ type: "text", text: output.text }],
          execute: ({ text }, toolContext) =>
            Effect.gen(function* () {
              authorizations.push(toolContext)
              executions.push(text)
              toolState.active++
              toolState.maxActive = Math.max(toolState.maxActive, toolState.active)
              if (toolState.active === controls.toolsReady && controls.toolsStarted) {
                controls.toolsStarted.open()
              }
              const gate = controls.toolGate
              if (gate) yield* Effect.promise(() => gate.promise)
              return { text }
            }).pipe(Effect.ensuring(Effect.sync(() => void toolState.active--))),
        }),
        defect: Tool.make({
          description: "Fail unexpectedly",
          input: Schema.Struct({}),
          output: Schema.Struct({}),
          execute: () => Effect.die("unexpected tool defect"),
        }),
        ...(script.withReadTool !== true
          ? {}
          : {
              read: Tool.make({
                description: "Read a file",
                input: Schema.Struct({ path: Schema.String }),
                output: Schema.Struct({ text: Schema.String }),
                toModelOutput: ({ output }) => [{ type: "text", text: output.text }],
                execute: ({ path: target }) =>
                  Effect.try({
                    try: () => ({ text: readFileSync(target, "utf8") }),
                    catch: (cause) => new Tool.Failure({ message: `read failed: ${String(cause)}` }),
                  }),
              }),
            }),
      }),
    ),
  )
  const echoNode = makeLocationNode({ name: "test/runner-harness-tools", layer: echo, deps: [ToolRegistry.node] })

  const policies = Layer.effectDiscard(
    Effect.gen(function* () {
      if (!script.policies?.length) return
      const gate = yield* ToolPolicyGate.Service
      yield* gate.install(script.policies).pipe(Effect.orDie)
    }),
  )
  const policyNode = makeLocationNode({
    name: "test/runner-harness-policies",
    layer: policies,
    deps: [ToolPolicyGate.node],
  })

  const recoveryStore = script.providerRecoveryStore === true
  const recordProviderFailed = ((model: ModelV2.Ref, at: number, fault: ProviderRecovery.Fault) =>
    Effect.gen(function* () {
      controls.providerFaults.push(fault)
      return yield* (yield* SettingsConfigStore.Service)
        .update("provider_recovery", (current) =>
          ProviderRecovery.exhausted(ProviderRecovery.decode(current), model, at, fault),
        )
        .pipe(
          Effect.as(true),
          Effect.catchCause(() => Effect.succeed(false)),
        )
    })) as unknown as SessionRunnerModel.Interface["providerFailed"]
  const recordProviderSucceeded = ((model: ModelV2.Ref) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis
      yield* (yield* SettingsConfigStore.Service)
        .update("provider_recovery", (current) => ProviderRecovery.served(ProviderRecovery.decode(current), model, at))
        .pipe(Effect.ignore)
    })) as unknown as SessionRunnerModel.Interface["providerSucceeded"]
  const recordProviderRecoveryFailures = ((model: ModelV2.Ref) =>
    Effect.gen(function* () {
      return yield* (yield* SettingsConfigStore.Service).all().pipe(
        Effect.map(
          (config) => ProviderRecovery.decode(config["provider_recovery"])[ProviderRecovery.key(model)]?.failures ?? 0,
        ),
        Effect.catchCause(() => Effect.succeed(0)),
      )
    })) as unknown as SessionRunnerModel.Interface["providerRecoveryFailures"]

  const models = SessionRunnerModel.layerWith(
    (session) =>
      Effect.gen(function* () {
        const hook = controls.modelResolveHook
        if (hook) yield* hook
        if (controls.modelResolveFailure) return yield* Effect.fail(controls.modelResolveFailure)
        if (session.model?.id === "replacement") return replacementModel
        return controls.currentModel ?? model
      }),
    () => Effect.succeed(controls.modelTaxonomy),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    recoveryStore ? recordProviderFailed : undefined,
    recoveryStore ? recordProviderSucceeded : undefined,
    recoveryStore ? recordProviderRecoveryFailures : undefined,
  )

  const systemContextKey = SystemContext.Key.make("test/harness-context")
  const systemContext = Layer.effectDiscard(
    SystemContextRegistry.Service.pipe(
      Effect.flatMap((registry) =>
        registry.register({
          key: systemContextKey,
          load: Effect.sync(() =>
            SystemContext.combine(
              controls.systemRemoved
                ? []
                : [
                    SystemContext.make({
                      key: systemContextKey,
                      codec: Schema.toCodecJson(Schema.String),
                      load: Effect.gen(function* () {
                        const hook = controls.systemLoadHook
                        if (hook) yield* hook
                        return controls.systemUnavailable ? SystemContext.unavailable : controls.systemBaseline
                      }),
                      baseline: String,
                      update: (_previous, current) => current,
                      removed: () => SYSTEM_CONTEXT_REMOVED_MESSAGE,
                    }),
                  ],
            ),
          ),
        }),
      ),
    ),
  ).pipe(Layer.provideMerge(AppNodeBuilder.build(SystemContextRegistry.node)))

  const referenceGuidance = Layer.mock(ReferenceGuidance.Service, { load: () => Effect.succeed(SystemContext.empty) })

  const snapshotCaptures: Snapshot.ID[] = []
  const snapshotFiles = script.snapshotFiles?.map((file) => RelativePath.make(file))
  const snapshotLayer =
    snapshotFiles === undefined
      ? Snapshot.noopLayer
      : Layer.succeed(
          Snapshot.Service,
          Snapshot.Service.of({
            capture: () =>
              Effect.sync(() => {
                const id = Snapshot.ID.make(`snapshot_${snapshotCaptures.length + 1}`)
                snapshotCaptures.push(id)
                return id
              }),
            files: () => Effect.succeed(snapshotFiles),
            diff: () => Effect.succeed([]),
            read: () => Effect.die("runner-harness snapshot.read is unused"),
            preview: () => Effect.die("runner-harness snapshot.preview is unused"),
            restore: () => Effect.die("runner-harness snapshot.restore is unused"),
            checkout: () => Effect.die("runner-harness snapshot.checkout is unused"),
          }),
        )

  const config = Layer.succeed(
    Config.Service,
    Config.Service.of({
      entries: () =>
        Effect.succeed([
          new Config.Document({
            type: "document",
            info: new Config.Info({
              ...(controls.harnessDrives === undefined ? {} : { harness_drives: controls.harnessDrives }),
              ...(script.providerConnection === undefined ? {} : { provider_connection: script.providerConnection }),
            }),
          }),
        ]),
    }),
  )

  const runnerLayer = AppNodeBuilder.build(SessionRunnerLLM.node, [
    [Snapshot.node, snapshotLayer],
    [LayerNodePlatform.llmClient, clientLayer],
    [SessionRunnerModel.node, models],
    [SystemContextRegistry.node, systemContext],
    [Location.node, Location.boundNode({ directory })],
    [ReferenceGuidance.node, referenceGuidance],
    [Config.node, config],
    ...(script.dataRoot === undefined ? [] : ([[Global.node, Global.layerWith({ data: script.dataRoot })]] as const)),
  ])

  const execution = Layer.effect(
    SessionExecution.Service,
    Effect.gen(function* () {
      const sessionRunner = yield* SessionRunner.Service
      const coordinator = yield* SessionRunCoordinator.make<SessionV2.ID, SessionRunner.RunError>({
        drain: (sessionID, force) => sessionRunner.run({ sessionID, force }),
      })
      return SessionExecution.Service.of({
        active: coordinator.active,
        resume: coordinator.run,
        adopt: coordinator.adopt,
        wake: coordinator.wake,
        interrupt: coordinator.interrupt,
        stopping: coordinator.stopping,
        stopCommand: () => Effect.succeed(false),
      })
    }),
  ).pipe(
    Layer.provide(
      script.providerRecoveryStore === true
        ? Layer.mergeAll(runnerLayer, SettingsConfigStore.layer)
        : runnerLayer,
    ),
  )

  const layer = AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionProjector.node,
      SessionStore.node,
      ApplicationTools.node,
      AgentV2.node,
      ToolRegistry.node,
      ToolRegistry.toolsNode,
      echoNode,
      ...(script.withExitTool === true ? [ExitTool.node] : []),
      policyNode,
      SessionRunnerModel.node,
      SystemContextRegistry.node,
      ReferenceGuidance.node,
      Config.node,
      Snapshot.node,
      PluginV2.node,

      SessionScheduler.node,
      SessionMaintenance.node,
      SessionRunnerLLM.node,
      SessionExecution.node,
      SessionV2.node,
      AgentConfigStore.node,
      SessionComponentRegistry.node,
      ...(script.providerRecoveryStore === true ? [SettingsConfigStore.node] : []),
    ]),
    [
      [LayerNodePlatform.llmClient, clientLayer],
      [SessionRunnerModel.node, models],
      [SystemContextRegistry.node, systemContext],
      [Location.node, Location.boundNode({ directory })],
        [ReferenceGuidance.node, referenceGuidance],
      [Snapshot.node, snapshotLayer],
      [SessionExecution.node, execution],
      [Config.node, config],
      ...(script.dataRoot === undefined ? [] : ([[Global.node, Global.layerWith({ data: script.dataRoot })]] as const)),
    ],
  )

  const seedSession = (id: SessionV2.ID) =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* db
        .insert(SessionTable)
        .values({ id, slug: id, directory, title: "test", version: "test" })
        .onConflictDoNothing()
        .run()
        .pipe(Effect.orDie)
    })

  const seed = Effect.gen(function* () {
    const plugins = yield* PluginV2.Service
    yield* plugins.markReady
    yield* seedSession(HARNESS_SESSION)
    const agentConfigs = yield* AgentConfigStore.Service
    yield* agentConfigs.setLayers("nova", [
      new ConfigAgent.Info({
        compaction: new ConfigCompaction.Info({
          buffer: controls.compactionBuffer,
          keep: new ConfigCompaction.Keep({ tokens: controls.compactionKeepTokens }),
        }),
        ...(script.workingFolderReminder === true ? {} : { nudges: quietNudges() }),
      }),
    ])
    const roster = yield* AgentV2.Service
    yield* roster.transform((draft) =>
      draft.update(AgentV2.DEFAULT_COLLEAGUE_ID, (agent) => {
        agent.toolClock = script.toolClock === true
        agent.wakeFeeling = script.toolClock === true
      }),
    )
  })

  const currentPrefix = Effect.gen(function* () {
    const { db } = yield* Database.Service
    const row = yield* db
      .select({ seq: SessionMessageTable.seq })
      .from(SessionMessageTable)
      .where(eq(SessionMessageTable.session_id, HARNESS_SESSION))
      .orderBy(desc(SessionMessageTable.seq))
      .limit(1)
      .get()
      .pipe(Effect.orDie)
    const prefixSeq = row?.seq ?? 0
    return { prefixSeq, prefixHash: yield* SessionHistory.prefixHash(db, HARNESS_SESSION, prefixSeq) }
  })

  const replayProjection = (id: SessionV2.ID) =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      const recorded = yield* db
        .select()
        .from(EventTable)
        .where(eq(EventTable.aggregate_id, id))
        .orderBy(asc(EventTable.seq))
        .all()
        .pipe(Effect.orDie)

      yield* events.remove(id)
      yield* db.delete(SessionInputTable).where(eq(SessionInputTable.session_id, id)).run().pipe(Effect.orDie)
      yield* db.delete(SessionMessageTable).where(eq(SessionMessageTable.session_id, id)).run().pipe(Effect.orDie)
      yield* db.delete(SessionCompactionTable).where(eq(SessionCompactionTable.session_id, id)).run().pipe(Effect.orDie)
      yield* events.replayAll(
        recorded.map((event) => ({
          id: event.id,
          aggregateID: event.aggregate_id,
          seq: event.seq,
          type: event.type,
          data: event.data,
        })),
      )
    })

  return {
    requests,
    maintenanceRequests,
    utilityRequests,
    toolSummaryRequests,
    snapshotCaptures,
    executions,
    authorizations,
    toolState,
    model,
    replacementModel,
    makeModel,
    clientLayer,
    layer,
    seed,
    seedSession,
    replayProjection,
    currentPrefix,
    controls,
  }
}

export const messageTexts = (request: LLMRequest, role: "user" | "system") =>
  request.messages.flatMap((message) =>
    message.role === role ? message.content.flatMap((content) => (content.type === "text" ? [content.text] : [])) : [],
  )

const isFeltPart = (content: LLMRequest["messages"][number]["content"][number]) =>
  (content.type === "tool-call" || content.type === "tool-result") && content.name === SessionNotice.FELT_TOOL

export const isHarnessInjected = (message: LLMRequest["messages"][number]) =>
  message.content.length > 0 &&
  ((message.role === "user" &&
    message.content.every((content) => content.type === "text" && (isSteerText(content.text) || isSpokenAutomated(content.text)))) ||
    message.content.every(isFeltPart))

export const injectedText = (message: LLMRequest["messages"][number]): string[] =>
  message.content.flatMap((content) =>
    content.type === "text"
      ? [content.text]
      : content.type === "tool-result" && content.result.type === "text"
        ? [String(content.result.value)]
        : [],
  )

export const heard = (message: { readonly type: string; readonly id?: string }) =>
  message.type === "user" || (message.type === "synthetic" && SessionNotice.isFelt(String(message.id ?? "")))

export const conversation = (request: LLMRequest) => request.messages.filter((message) => !isHarnessInjected(message))

export const messageRoles = (request: LLMRequest) => conversation(request).map((message) => message.role)

export const userTexts = (request: LLMRequest) =>
  conversation(request).flatMap((message) =>
    message.role === "user"
      ? message.content.flatMap((content) => (content.type === "text" ? [content.text] : []))
      : [],
  )

export const systemTexts = (request: LLMRequest) => messageTexts(request, "system")

export type RunnerHarness = ReturnType<typeof makeRunnerHarness>

export const completeTurn = (id: string, text: string): LLMEvent[] => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.textStart({ id }),
  LLMEvent.textDelta({ id, text }),
  LLMEvent.textEnd({ id }),
  LLMEvent.stepFinish({ index: 0, reason: "stop" }),
  LLMEvent.finish({ reason: "stop" }),
]

export const exitTurn = (result: string): LLMEvent[] => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.toolCall({ id: "exit-call", name: "exit", input: { result } }),
  LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
  LLMEvent.finish({ reason: "tool-calls" }),
]

export const awaitMarkedStep = (marker: string) =>
  Effect.gen(function* () {
    const marked = yield* Ref.make<ReadonlyArray<string>>([])
    const ended = yield* Ref.make<ReadonlyArray<string>>([])
    const done = yield* Deferred.make<void>()
    const pair = (id: string) =>
      Effect.gen(function* () {
        if (!(yield* Ref.get(marked)).includes(id)) return
        if (!(yield* Ref.get(ended)).includes(id)) return
        yield* Deferred.succeed(done, undefined).pipe(Effect.ignore)
      })
    const remember = (store: Ref.Ref<ReadonlyArray<string>>, id: string) =>
      Ref.update(store, (ids) => (ids.includes(id) ? ids : [...ids, id]))
    yield* (yield* subscribeNow(SessionEvent.Text.Ended)).pipe(
      Stream.filter((event) => event.data.sessionID === HARNESS_SESSION),
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const id = String(event.data.assistantMessageID)
          if (!event.data.text.includes(marker)) return
          yield* remember(marked, id)
          yield* pair(id)
        }),
      ),
      Effect.forkScoped,
    )
    yield* Stream.merge(yield* subscribeNow(SessionEvent.Step.Ended), yield* subscribeNow(SessionEvent.Step.Failed)).pipe(
      Stream.filter((event) => event.data.sessionID === HARNESS_SESSION),
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const id = String(event.data.assistantMessageID)
          yield* remember(ended, id)
          yield* pair(id)
        }),
      ),
      Effect.forkScoped,
    )
    return done
  })

export const resumeUntil = (marker: string) =>
  Effect.gen(function* () {
    const session = yield* SessionV2.Service
    const done = yield* awaitMarkedStep(marker)
    const running = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
    yield* Deferred.await(done)
    yield* session.interrupt(HARNESS_SESSION)
    yield* Fiber.interrupt(running)
    yield* Fiber.await(running)
  })

export const interruptAfter = (marker: string, trigger: () => void) =>
  Effect.gen(function* () {
    const session = yield* SessionV2.Service
    const done = yield* awaitMarkedStep(marker)
    trigger()
    yield* Deferred.await(done)
    yield* session.interrupt(HARNESS_SESSION)
  })

export const resumeAndStop = () =>
  Effect.gen(function* () {
    const session = yield* SessionV2.Service
    const settled = yield* Stream.merge(yield* subscribeNow(SessionEvent.Step.Ended), yield* subscribeNow(SessionEvent.Step.Failed)).pipe(
      Stream.filter((event) => event.data.sessionID === HARNESS_SESSION),
      Stream.take(1),
      Stream.runHead,
      Effect.forkScoped,
    )
    const running = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
    yield* Fiber.join(settled)
    yield* session.interrupt(HARNESS_SESSION)
    yield* Fiber.await(running)
  })

export const drive = <A, E>(harness: RunnerHarness, body: Effect.Effect<A, E, any>, label: string) =>
  runBounded(
    Effect.gen(function* () {
      yield* harness.seed
      const result = yield* body
      return result
    }).pipe(Effect.scoped, Effect.provide(harness.layer)) as unknown as Effect.Effect<A, E, never>,
    { ms: 60_000, label },
  )
