export * as SessionMessage from "./session-message"

import { Schema } from "effect"
import { optional } from "./schema"
import { ProviderMetadata, ToolContent } from "./llm"
import { Model } from "./model"
import { FileAttachment, Prompt } from "./prompt"
import { DateTimeUtcFromMillis, NonNegativeInt, PositiveInt, RelativePath, statics } from "./schema"
import { SessionID } from "./session-id"
import { ascending } from "./identifier"

export const ID = Schema.String.check(Schema.isStartsWith("msg_")).pipe(
  Schema.brand("Session.Message.ID"),
  statics((schema) => ({ create: () => schema.make("msg_" + ascending()) })),
)
export type ID = typeof ID.Type

export const ErrorTags = [
  "InvalidRequest",
  "NoRoute",
  "Authentication",
  "RateLimit",
  "QuotaExceeded",
  "ContentPolicy",
  "ProviderInternal",
  "Transport",
  "OfflineBlocked",
  "InvalidProviderOutput",
  "UnknownProvider",
  "Interrupted",
  "ToolFailure",
] as const
export type ErrorTag = (typeof ErrorTags)[number]

export interface UnknownError extends Schema.Schema.Type<typeof UnknownError> {}
export const UnknownError = Schema.Struct({
  type: Schema.Literal("unknown"),
  message: Schema.String,
  _tag: Schema.String.pipe(optional),
  retryable: Schema.Boolean.pipe(optional),
  status: PositiveInt.pipe(optional),
}).annotate({ identifier: "Session.Error.Unknown" })

const Base = {
  id: ID,
  metadata: Schema.Record(Schema.String, Schema.Unknown).pipe(optional),
  time: Schema.Struct({ created: DateTimeUtcFromMillis }),
  seq: NonNegativeInt.pipe(optional),
}

export const Reaction = Schema.Struct({
  emoji: Schema.String,
  by: Schema.Literals(["agent", "owner"]),
}).annotate({ identifier: "Session.Message.Reaction" })
export type Reaction = typeof Reaction.Type

export const Sound = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
}).annotate({ identifier: "Session.Message.Sound" })
export type Sound = typeof Sound.Type

export interface AgentSwitched extends Schema.Schema.Type<typeof AgentSwitched> {}
export const AgentSwitched = Schema.Struct({
  ...Base,
  type: Schema.Literal("agent-switched"),
  agent: Schema.NullOr(Schema.String),
}).annotate({ identifier: "Session.Message.AgentSwitched" })

export interface ModelSwitched extends Schema.Schema.Type<typeof ModelSwitched> {}
export const ModelSwitched = Schema.Struct({
  ...Base,
  type: Schema.Literal("model-switched"),
  model: Schema.NullOr(Model.Ref),
}).annotate({ identifier: "Session.Message.ModelSwitched" })

export interface User extends Schema.Schema.Type<typeof User> {}
export const User = Schema.Struct({
  ...Base,
  text: Prompt.fields.text,
  files: Prompt.fields.files,
  agents: Prompt.fields.agents,
  origin: Prompt.fields.origin,
  reactions: Schema.Array(Reaction).pipe(optional),
  type: Schema.Literal("user"),
}).annotate({ identifier: "Session.Message.User" })

export interface Colleague extends Schema.Schema.Type<typeof Colleague> {}
export const Colleague = Schema.Struct({
  ...Base,
  type: Schema.Literal("colleague"),
  sender: Schema.String,
  senderSessionID: Schema.String.pipe(optional),
  turn: Schema.Literals(["ask", "answer", "announce"]),
  text: Schema.String,
  hops: Schema.Finite.pipe(optional),
  path: Schema.Array(Schema.String).pipe(optional),
  conversation: Schema.String.pipe(optional),
  participants: Schema.Array(Schema.String).pipe(optional),
  names: Schema.Record(Schema.String, Schema.String).pipe(optional),
}).annotate({ identifier: "Session.Message.Colleague" })

export interface Synthetic extends Schema.Schema.Type<typeof Synthetic> {}
export const SyntheticRepair = Schema.Struct({
  type: Schema.Literal("unpin-device"),
  device: Schema.NonEmptyString,
}).annotate({ identifier: "Session.Message.SyntheticRepair" })
export type SyntheticRepair = typeof SyntheticRepair.Type

export const Synthetic = Schema.Struct({
  ...Base,
  sessionID: SessionID,
  text: Schema.String,
  repair: SyntheticRepair.pipe(optional),
  type: Schema.Literal("synthetic"),
}).annotate({ identifier: "Session.Message.Synthetic" })

export interface System extends Schema.Schema.Type<typeof System> {}
export const System = Schema.Struct({
  ...Base,
  type: Schema.Literal("system"),
  text: Schema.String,
}).annotate({ identifier: "Session.Message.System" })

export interface Shell extends Schema.Schema.Type<typeof Shell> {}
export const Shell = Schema.Struct({
  ...Base,
  type: Schema.Literal("shell"),
  callID: Schema.String,
  command: Schema.String,
  output: Schema.String,
  time: Schema.Struct({
    created: DateTimeUtcFromMillis,
    completed: DateTimeUtcFromMillis.pipe(optional),
  }),
}).annotate({ identifier: "Session.Message.Shell" })

export interface ToolStatePending extends Schema.Schema.Type<typeof ToolStatePending> {}
export const ToolStatePending = Schema.Struct({
  status: Schema.Literal("pending"),
  input: Schema.String,
}).annotate({ identifier: "Session.Message.ToolState.Pending" })

export interface ToolStateRunning extends Schema.Schema.Type<typeof ToolStateRunning> {}
export const ToolStateRunning = Schema.Struct({
  status: Schema.Literal("running"),
  input: Schema.Record(Schema.String, Schema.Unknown),
  structured: Schema.Record(Schema.String, Schema.Unknown),
  content: ToolContent.pipe(Schema.Array),
}).annotate({ identifier: "Session.Message.ToolState.Running" })

export interface ToolStateCompleted extends Schema.Schema.Type<typeof ToolStateCompleted> {}
export const ToolStateCompleted = Schema.Struct({
  status: Schema.Literal("completed"),
  input: Schema.Record(Schema.String, Schema.Unknown),
  attachments: FileAttachment.pipe(Schema.Array, optional),
  content: ToolContent.pipe(Schema.Array),
  outputPaths: Schema.Array(Schema.String).pipe(optional),
  structured: Schema.Record(Schema.String, Schema.Unknown),
  result: Schema.Unknown.pipe(optional),
}).annotate({ identifier: "Session.Message.ToolState.Completed" })

export interface ToolStateError extends Schema.Schema.Type<typeof ToolStateError> {}
export const ToolStateError = Schema.Struct({
  status: Schema.Literal("error"),
  input: Schema.Record(Schema.String, Schema.Unknown),
  content: ToolContent.pipe(Schema.Array),
  structured: Schema.Record(Schema.String, Schema.Unknown),
  error: UnknownError,
  result: Schema.Unknown.pipe(optional),
}).annotate({ identifier: "Session.Message.ToolState.Error" })

export const ToolState = Schema.Union([ToolStatePending, ToolStateRunning, ToolStateCompleted, ToolStateError]).pipe(
  Schema.toTaggedUnion("status"),
)
export type ToolState = ToolStatePending | ToolStateRunning | ToolStateCompleted | ToolStateError

export interface AssistantTool extends Schema.Schema.Type<typeof AssistantTool> {}
export const AssistantTool = Schema.Struct({
  type: Schema.Literal("tool"),
  id: Schema.String,
  name: Schema.String,
  title: Schema.String.pipe(optional),
  provider: Schema.Struct({
    executed: Schema.Boolean,
    metadata: ProviderMetadata.pipe(optional),
    resultMetadata: ProviderMetadata.pipe(optional),
  }).pipe(optional),
  state: ToolState,
  time: Schema.Struct({
    created: DateTimeUtcFromMillis,
    ran: DateTimeUtcFromMillis.pipe(optional),
    completed: DateTimeUtcFromMillis.pipe(optional),
    pruned: DateTimeUtcFromMillis.pipe(optional),
  }),
}).annotate({ identifier: "Session.Message.Assistant.Tool" })

export interface AssistantText extends Schema.Schema.Type<typeof AssistantText> {}
export const AssistantText = Schema.Struct({
  type: Schema.Literal("text"),
  id: Schema.String,
  text: Schema.String,
}).annotate({ identifier: "Session.Message.Assistant.Text" })

export interface AssistantReasoning extends Schema.Schema.Type<typeof AssistantReasoning> {}
export const AssistantReasoning = Schema.Struct({
  type: Schema.Literal("reasoning"),
  id: Schema.String,
  text: Schema.String,
  providerMetadata: ProviderMetadata.pipe(optional),
  time: Schema.Struct({
    created: DateTimeUtcFromMillis,
    completed: DateTimeUtcFromMillis.pipe(optional),
  }).pipe(optional),
}).annotate({ identifier: "Session.Message.Assistant.Reasoning" })

export const AssistantContent = Schema.Union([AssistantText, AssistantReasoning, AssistantTool]).pipe(
  Schema.toTaggedUnion("type"),
)
export type AssistantContent = AssistantText | AssistantReasoning | AssistantTool

export const ContextFinding = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("duplicate-tool-output"),
    tool: Schema.String,
    target: Schema.String.pipe(optional),
    occurrences: PositiveInt,
    repeatedTokens: NonNegativeInt,
  }),
  Schema.Struct({
    kind: Schema.Literal("dominant-tool-output"),
    tool: Schema.String,
    target: Schema.String.pipe(optional),
    tokens: NonNegativeInt,
    percent: Schema.Finite,
  }),
  Schema.Struct({
    kind: Schema.Literal("category-budget"),
    category: Schema.Literals(["system", "messages", "retrieval", "memory", "tool_output"]),
    limitTokens: NonNegativeInt,
    beforeTokens: NonNegativeInt,
    afterTokens: NonNegativeInt,
    affectedMessages: NonNegativeInt,
    protected: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("budget-overrun"),
    limitTokens: NonNegativeInt,
    afterTokens: NonNegativeInt,
    keptMessages: NonNegativeInt,
  }),
]).pipe(Schema.toTaggedUnion("kind"))
export type ContextFinding = typeof ContextFinding.Type

export interface PromptAnchor extends Schema.Schema.Type<typeof PromptAnchor> {}
export const PromptAnchor = Schema.Struct({
  sessionID: SessionID,
  contextEpoch: NonNegativeInt,
  providerID: Schema.String,
  modelID: Schema.String,
  variant: Schema.String.pipe(optional),
  serverKey: Schema.String,
  routeID: Schema.String,
  protocolID: Schema.String,
  servedBy: Schema.String.pipe(optional),
  controllerKey: Schema.String,
  shapeKey: Schema.String,
  heuristicTokens: PositiveInt,
  reportedTokens: PositiveInt,
}).annotate({ identifier: "Session.Message.PromptAnchor" })

export interface Context extends Schema.Schema.Type<typeof Context> {}
export const Context = Schema.Struct({
  window: PositiveInt,
  estimatedTokens: NonNegativeInt,
  findings: Schema.Array(ContextFinding),
  promptAnchor: PromptAnchor.pipe(optional),
}).annotate({ identifier: "Session.Message.Context" })

export const TurnPhase = Schema.Literals([
  "prepare",
  "context-load",
  "model-recovery",
  "request-build",
  "context-fit",
  "memory-embed",
  "memory-search",
  "memory-rerank",
  "compaction",
  "exit-review",
  "nudge-judge",
  "tool-summary",
  "snapshot",
  "snapshot-before",
  "snapshot-after",
  "scheduler-wait",
  "provider-setup",
  "provider-prefill",
  "generation",
  "capability-queue",
  "capability-load",
  "capability-run",
])
export type TurnPhase = typeof TurnPhase.Type

export const SnapshotPhase = Schema.Literals(["repository", "status", "persist", "hash"])
export type SnapshotPhase = typeof SnapshotPhase.Type

export const SnapshotPhaseTiming = Schema.Struct({
  phase: SnapshotPhase,
  startedAt: NonNegativeInt,
  completedAt: NonNegativeInt.pipe(optional),
})

export const TurnPhaseRecall = Schema.Struct({
  retrieved: NonNegativeInt,
  shown: NonNegativeInt,
  omitted: NonNegativeInt,
  tokens: NonNegativeInt,
  protectedCount: NonNegativeInt,
  vector: Schema.Boolean,
  reranked: Schema.Boolean,
})
export type TurnPhaseRecall = typeof TurnPhaseRecall.Type
export type SnapshotPhaseTiming = typeof SnapshotPhaseTiming.Type

export const TurnPhaseTiming = Schema.Struct({
  phase: TurnPhase,
  startedAt: NonNegativeInt,
  completedAt: NonNegativeInt.pipe(optional),
  details: Schema.Array(SnapshotPhaseTiming).pipe(optional),
  recall: TurnPhaseRecall.pipe(optional),
})
export type TurnPhaseTiming = typeof TurnPhaseTiming.Type

export const ProviderAttemptTiming = Schema.Struct({
  attempt: PositiveInt,
  dispatchedAt: NonNegativeInt,
  firstTokenAt: NonNegativeInt.pipe(optional),
  completedAt: NonNegativeInt.pipe(optional),
  outcome: Schema.Literals(["running", "completed", "failed", "interrupted", "retry"]),
})
export type ProviderAttemptTiming = typeof ProviderAttemptTiming.Type

export const TurnTiming = Schema.Struct({
  startedAt: NonNegativeInt,
  completedAt: NonNegativeInt.pipe(optional),
  phases: Schema.Array(TurnPhaseTiming),
  providerAttempts: Schema.Array(ProviderAttemptTiming),
})
export type TurnTiming = typeof TurnTiming.Type

export const PrefixCacheObservation = Schema.Struct({
  promptBytes: NonNegativeInt,
  matchedPrefixBytes: NonNegativeInt,
  expectedCachedTokens: NonNegativeInt,
  comparedEntries: NonNegativeInt,
  ttlMinutes: Schema.Finite,
  observedAt: NonNegativeInt,
})
export type PrefixCacheObservation = typeof PrefixCacheObservation.Type

export const AcceptedExit = Schema.Struct({
  result: Schema.String,
  time: DateTimeUtcFromMillis,
}).annotate({ identifier: "Session.Message.AcceptedExit" })
export type AcceptedExit = typeof AcceptedExit.Type

export interface Assistant extends Schema.Schema.Type<typeof Assistant> {}
export const Assistant = Schema.Struct({
  ...Base,
  type: Schema.Literal("assistant"),
  agent: Schema.String,
  model: Model.Ref,
  content: AssistantContent.pipe(Schema.Array),
  snapshot: Schema.Struct({
    start: Schema.String.pipe(optional),
    end: Schema.String.pipe(optional),
    files: Schema.Array(RelativePath).pipe(optional),
  }).pipe(optional),
  finish: Schema.String.pipe(optional),
  cost: Schema.Finite.pipe(optional),
  tokens: Schema.Struct({
    input: Schema.Finite,
    output: Schema.Finite,
    reasoning: Schema.Finite,
    cache: Schema.Struct({ read: Schema.Finite, write: Schema.Finite }),
  }).pipe(optional),
  context: Context.pipe(optional),
  timing: TurnTiming.pipe(optional),
  prefixCache: PrefixCacheObservation.pipe(optional),
  acceptedExit: AcceptedExit.pipe(optional),
  emotion: Schema.String.pipe(optional),
  emotions: Schema.Array(Schema.Struct({ text: Schema.String, emotion: Schema.String })).pipe(optional),
  reactions: Schema.Array(Reaction).pipe(optional),
  sounds: Schema.Array(Sound).pipe(optional),
  error: UnknownError.pipe(optional),
  time: Schema.Struct({
    created: DateTimeUtcFromMillis,
    completed: DateTimeUtcFromMillis.pipe(optional),
  }),
}).annotate({ identifier: "Session.Message.Assistant" })

export interface Compaction extends Schema.Schema.Type<typeof Compaction> {}
export const Compaction = Schema.Struct({
  ...Base,
  type: Schema.Literal("compaction"),
  reason: Schema.Literals(["auto", "manual"]),
  summary: Schema.String,
  recent: Schema.String,
  generatedChars: NonNegativeInt.pipe(optional),
  time: Schema.Struct({
    created: DateTimeUtcFromMillis,
    completed: DateTimeUtcFromMillis.pipe(optional),
  }),
}).annotate({ identifier: "Session.Message.Compaction" })

export interface CompactionStatus extends Schema.Schema.Type<typeof CompactionStatus> {}
export const CompactionStatus = Schema.Struct({
  ...Base,
  type: Schema.Literal("compaction-status"),
  reason: Schema.Literals(["auto", "manual"]),
  status: Schema.Literals(["queued", "running", "failed"]),
  generatedChars: NonNegativeInt,
  failure: Schema.String.pipe(optional),
  time: Schema.Struct({
    created: DateTimeUtcFromMillis,
    completed: DateTimeUtcFromMillis.pipe(optional),
  }),
}).annotate({ identifier: "Session.Message.CompactionStatus" })

export const Message = Schema.Union([
  AgentSwitched,
  ModelSwitched,
  User,
  Colleague,
  Synthetic,
  System,
  Shell,
  Assistant,
  Compaction,
  CompactionStatus,
])
  .pipe(Schema.toTaggedUnion("type"))
  .annotate({ identifier: "Session.Message" })
export type Message =
  | AgentSwitched
  | ModelSwitched
  | User
  | Colleague
  | Synthetic
  | System
  | Shell
  | Assistant
  | Compaction
  | CompactionStatus
export type Type = Message["type"]
