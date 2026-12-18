export * as SessionEvent from "./session-event"

import { Schema } from "effect"
import { optional } from "./schema"
import { Event } from "./event"
import { ProviderMetadata, ToolContent } from "./llm"
import { Delivery } from "./session-delivery"
import { Model } from "./model"
import { DateTimeUtcFromMillis, NonNegativeInt, RelativePath } from "./schema"
import { FileAttachment, Prompt } from "./prompt"
import { SessionFeature } from "./session-feature"
import { SessionID } from "./session-id"
import { SessionStrict } from "./session-strict"
import { SessionType } from "./session-type"
import { Location } from "./location"
import { SessionMessage } from "./session-message"
import { Revert } from "./revert"
import { SessionProviderRecovery } from "./session-provider-recovery"

export { FileAttachment }

export const Source = Schema.Struct({
  start: NonNegativeInt,
  end: NonNegativeInt,
  text: Schema.String,
}).annotate({
  identifier: "session.next.event.source",
})
export interface Source extends Schema.Schema.Type<typeof Source> {}

const Base = {
  timestamp: DateTimeUtcFromMillis,
  sessionID: SessionID,
}
const PromptFields = {
  ...Base,
  messageID: SessionMessage.ID,
  prompt: Prompt,
  delivery: Delivery,
}

const options = {
  durable: {
    aggregate: "sessionID",
    version: 1,
  },
} as const
const stepSettlementOptions = {
  durable: {
    aggregate: "sessionID",
    version: 2,
  },
} as const
const compactionSettlementOptions = {
  durable: {
    aggregate: "sessionID",
    version: 2,
  },
} as const

export const UnknownError = SessionMessage.UnknownError
export type UnknownError = SessionMessage.UnknownError

export const AgentSwitched = Event.define({
  type: "session.next.agent.switched",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    agent: Schema.NullOr(Schema.String),
  },
})
export type AgentSwitched = typeof AgentSwitched.Type

export const ModelSwitched = Event.define({
  type: "session.next.model.switched",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    model: Schema.NullOr(Model.Ref),
  },
})
export type ModelSwitched = typeof ModelSwitched.Type

export const ResponderSwitched = Event.define({
  type: "session.next.responder.switched",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    responder: Schema.NullOr(Schema.Literals(["nova", "operator"])),
  },
})
export type ResponderSwitched = typeof ResponderSwitched.Type

export const StrictSwitched = Event.define({
  type: "session.next.strict.switched",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    strict: Schema.NullOr(SessionStrict.Override),
  },
})
export type StrictSwitched = typeof StrictSwitched.Type

export const FeatureSwitched = Event.define({
  type: "session.next.feature.switched",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    feature: SessionFeature.Name,
    enabled: Schema.NullOr(Schema.Boolean),
  },
})
export type FeatureSwitched = typeof FeatureSwitched.Type

export const TypeSwitched = Event.define({
  type: "session.next.type.switched",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    sessionType: Schema.NullOr(SessionType.Info),
  },
})
export type TypeSwitched = typeof TypeSwitched.Type


export const DeviceSwitched = Event.define({
  type: "session.next.device.switched",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    device: Schema.NullOr(Schema.String),
  },
})
export type DeviceSwitched = typeof DeviceSwitched.Type

export const PrioritySwitched = Event.define({
  type: "session.next.priority.switched",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    priority: Schema.NullOr(Schema.Finite),
  },
})
export type PrioritySwitched = typeof PrioritySwitched.Type

export const ControlBindingSwitched = Event.define({
  type: "session.next.control-binding.switched",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    controlBinding: Schema.NullOr(Schema.NonEmptyString),
  },
})
export type ControlBindingSwitched = typeof ControlBindingSwitched.Type

export const Moved = Event.define({
  type: "session.next.moved",
  ...options,
  schema: {
    ...Base,
    location: Location.Ref,
    subdirectory: RelativePath.pipe(optional),
  },
})
export type Moved = typeof Moved.Type

export const Completed = Event.define({
  type: "session.next.completed",
  ...options,
  schema: {
    ...Base,
    result: Schema.Unknown.pipe(optional),
  },
})
export type Completed = typeof Completed.Type

export const ExitAccepted = Event.define({
  type: "session.next.exit.accepted",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    result: Schema.String,
  },
})
export type ExitAccepted = typeof ExitAccepted.Type

export const EmotionRead = Event.define({
  type: "session.next.emotion.read",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    emotion: Schema.String,
    sentences: Schema.Array(Schema.Struct({ text: Schema.String, emotion: Schema.String })).pipe(Schema.optional),
  },
})
export type EmotionRead = typeof EmotionRead.Type

export const Reacted = Event.define({
  type: "session.next.reacted",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    reactions: Schema.Array(SessionMessage.Reaction),
  },
})
export type Reacted = typeof Reacted.Type

export const Sounded = Event.define({
  type: "session.next.sounded",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    sound: SessionMessage.Sound,
    autoplay: Schema.Boolean,
  },
})
export type Sounded = typeof Sounded.Type

export const Prompted = Event.define({
  type: "session.next.prompted",
  ...options,
  schema: PromptFields,
})
export type Prompted = typeof Prompted.Type

export const PromptAdmitted = Event.define({
  type: "session.next.prompt.admitted",
  ...options,
  schema: PromptFields,
})
export type PromptAdmitted = typeof PromptAdmitted.Type

export const PromptCancelled = Event.define({
  type: "session.next.prompt.cancelled",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
  },
})
export type PromptCancelled = typeof PromptCancelled.Type

export const ContextUpdated = Event.define({
  type: "session.next.context.updated",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    text: Schema.String,
  },
})
export type ContextUpdated = typeof ContextUpdated.Type

export const Synthetic = Event.define({
  type: "session.next.synthetic",
  ...options,
  schema: {
    ...Base,
    messageID: SessionMessage.ID,
    text: Schema.String,
    repair: SessionMessage.SyntheticRepair.pipe(optional),
  },
})
export type Synthetic = typeof Synthetic.Type

export namespace ProviderAttempt {
  export const Started = Event.define({
    type: "session.next.provider-attempt.started",
    ...options,
    schema: {
      ...Base,
      recovery: SessionProviderRecovery.Info,
    },
  })
  export type Started = typeof Started.Type

  export const Settled = Event.define({
    type: "session.next.provider-attempt.settled",
    ...options,
    schema: {
      ...Base,
      attemptID: Event.ID,
      outcome: Schema.Literals(["completed", "failed", "interrupted"]),
    },
  })
  export type Settled = typeof Settled.Type

  export const Abandoned = Event.define({
    type: "session.next.provider-attempt.abandoned",
    ...options,
    schema: {
      ...Base,
      attemptID: Event.ID,
      reason: Schema.Literal("new-input"),
    },
  })
  export type Abandoned = typeof Abandoned.Type
}

export const MessageRecorded = Event.define({
  type: "session.next.message.recorded",
  ...options,
  schema: {
    ...Base,
    message: SessionMessage.Message,
  },
})
export type MessageRecorded = typeof MessageRecorded.Type

export namespace Shell {
  export const Started = Event.define({
    type: "session.next.shell.started",
    ...options,
    schema: {
      ...Base,
      messageID: SessionMessage.ID,
      callID: Schema.String,
      command: Schema.String,
    },
  })
  export type Started = typeof Started.Type

  export const Ended = Event.define({
    type: "session.next.shell.ended",
    ...options,
    schema: {
      ...Base,
      callID: Schema.String,
      output: Schema.String,
    },
  })
  export type Ended = typeof Ended.Type
}

export namespace Step {
  export const Started = Event.define({
    type: "session.next.step.started",
    ...options,
    schema: {
      ...Base,
      assistantMessageID: SessionMessage.ID,
      agent: Schema.String,
      model: Model.Ref,
      snapshot: Schema.String.pipe(optional),
      prefixCache: SessionMessage.PrefixCacheObservation.pipe(optional),
      contextWindow: Schema.Int.pipe(optional),
      contextEstimate: Schema.Int.pipe(optional),
    },
  })
  export type Started = typeof Started.Type

  export const Ended = Event.define({
    type: "session.next.step.ended",
    ...stepSettlementOptions,
    schema: {
      ...Base,
      assistantMessageID: SessionMessage.ID,
      finish: Schema.String,
      tokens: Schema.Struct({
        input: Schema.Finite,
        output: Schema.Finite,
        reasoning: Schema.Finite,
        cache: Schema.Struct({
          read: Schema.Finite,
          write: Schema.Finite,
        }),
      }),
      snapshot: Schema.String.pipe(optional),
      files: Schema.Array(RelativePath).pipe(optional),
      context: SessionMessage.Context.pipe(optional),
      timing: Schema.suspend(() => SessionMessage.TurnTiming).pipe(optional),
    },
  })
  export type Ended = typeof Ended.Type

  export const Failed = Event.define({
    type: "session.next.step.failed",
    ...stepSettlementOptions,
    schema: {
      ...Base,
      assistantMessageID: SessionMessage.ID,
      error: UnknownError,
    },
  })
  export type Failed = typeof Failed.Type
}

export namespace Text {
  export const Started = Event.define({
    type: "session.next.text.started",
    ...options,
    schema: {
      ...Base,
      assistantMessageID: SessionMessage.ID,
      textID: Schema.String,
    },
  })
  export type Started = typeof Started.Type

  export const Delta = Event.define({
    type: "session.next.text.delta",
    schema: {
      ...Base,
      assistantMessageID: SessionMessage.ID,
      textID: Schema.String,
      offset: NonNegativeInt.pipe(Schema.optional),
      delta: Schema.String,
    },
  })
  export type Delta = typeof Delta.Type

  export const Progress = Event.define({
    type: "session.next.text.progress",
    ...options,
    schema: {
      ...Base,
      assistantMessageID: SessionMessage.ID,
      textID: Schema.String,
      offset: NonNegativeInt,
      delta: Schema.String,
    },
  })
  export type Progress = typeof Progress.Type

  export const Ended = Event.define({
    type: "session.next.text.ended",
    ...options,
    schema: {
      ...Base,
      assistantMessageID: SessionMessage.ID,
      textID: Schema.String,
      text: Schema.String,
    },
  })
  export type Ended = typeof Ended.Type
}

export namespace Reasoning {
  export const Started = Event.define({
    type: "session.next.reasoning.started",
    ...options,
    schema: {
      ...Base,
      assistantMessageID: SessionMessage.ID,
      reasoningID: Schema.String,
      providerMetadata: ProviderMetadata.pipe(optional),
    },
  })
  export type Started = typeof Started.Type

  export const Delta = Event.define({
    type: "session.next.reasoning.delta",
    schema: {
      ...Base,
      assistantMessageID: SessionMessage.ID,
      reasoningID: Schema.String,
      offset: NonNegativeInt.pipe(Schema.optional),
      delta: Schema.String,
    },
  })
  export type Delta = typeof Delta.Type

  export const Progress = Event.define({
    type: "session.next.reasoning.progress",
    ...options,
    schema: {
      ...Base,
      assistantMessageID: SessionMessage.ID,
      reasoningID: Schema.String,
      offset: NonNegativeInt,
      delta: Schema.String,
    },
  })
  export type Progress = typeof Progress.Type

  export const Ended = Event.define({
    type: "session.next.reasoning.ended",
    ...options,
    schema: {
      ...Base,
      assistantMessageID: SessionMessage.ID,
      reasoningID: Schema.String,
      text: Schema.String,
      providerMetadata: ProviderMetadata.pipe(optional),
    },
  })
  export type Ended = typeof Ended.Type
}

export namespace Tool {
  const ToolBase = {
    ...Base,
    assistantMessageID: SessionMessage.ID,
    callID: Schema.String,
  }

  export namespace Input {
    export const Started = Event.define({
      type: "session.next.tool.input.started",
      ...options,
      schema: {
        ...ToolBase,
        name: Schema.String,
      },
    })
    export type Started = typeof Started.Type

    export const Delta = Event.define({
      type: "session.next.tool.input.delta",
      schema: {
        ...ToolBase,
        offset: NonNegativeInt.pipe(Schema.optional),
        delta: Schema.String,
      },
    })
    export type Delta = typeof Delta.Type

    export const Progress = Event.define({
      type: "session.next.tool.input.progress",
      ...options,
      schema: {
        ...ToolBase,
        offset: NonNegativeInt,
        delta: Schema.String,
      },
    })
    export type Progress = typeof Progress.Type

    export const Ended = Event.define({
      type: "session.next.tool.input.ended",
      ...options,
      schema: {
        ...ToolBase,
        text: Schema.String,
      },
    })
    export type Ended = typeof Ended.Type
  }

  export const Called = Event.define({
    type: "session.next.tool.called",
    ...options,
    schema: {
      ...ToolBase,
      tool: Schema.String,
      sideEffect: Schema.Literals(["read", "idempotent-write", "non-idempotent", "external-unknown"]).pipe(optional),
      input: Schema.Record(Schema.String, Schema.Unknown),
      provider: Schema.Struct({
        executed: Schema.Boolean,
        metadata: ProviderMetadata.pipe(optional),
      }),
    },
  })
  export type Called = typeof Called.Type

  export const Progress = Event.define({
    type: "session.next.tool.progress",
    ...options,
    schema: {
      ...ToolBase,
      structured: Schema.Record(Schema.String, Schema.Unknown),
      content: Schema.Array(ToolContent),
    },
  })
  export type Progress = typeof Progress.Type

  export const Success = Event.define({
    type: "session.next.tool.success",
    ...options,
    schema: {
      ...ToolBase,
      structured: Schema.Record(Schema.String, Schema.Unknown),
      content: Schema.Array(ToolContent),
      outputPaths: Schema.Array(Schema.String).pipe(optional),
      result: Schema.Unknown.pipe(optional),
      provider: Schema.Struct({
        executed: Schema.Boolean,
        metadata: ProviderMetadata.pipe(optional),
      }),
    },
  })
  export type Success = typeof Success.Type

  export const Failed = Event.define({
    type: "session.next.tool.failed",
    ...options,
    schema: {
      ...ToolBase,
      error: UnknownError,
      result: Schema.Unknown.pipe(optional),
      provider: Schema.Struct({
        executed: Schema.Boolean,
        metadata: ProviderMetadata.pipe(optional),
      }),
    },
  })
  export type Failed = typeof Failed.Type
}


export namespace Compaction {
  export const Started = Event.define({
    type: "session.next.compaction.started",
    ...options,
    schema: {
      ...Base,
      messageID: SessionMessage.ID,
      reason: Schema.Union([Schema.Literal("auto"), Schema.Literal("manual")]),
    },
  })
  export type Started = typeof Started.Type

  export const Granted = Event.define({
    type: "session.next.compaction.granted",
    ...options,
    schema: {
      ...Base,
      messageID: SessionMessage.ID,
    },
  })
  export type Granted = typeof Granted.Type

  export const Delta = Event.define({
    type: "session.next.compaction.delta",
    schema: {
      ...Base,
      messageID: SessionMessage.ID,
      text: Schema.String,
    },
  })
  export type Delta = typeof Delta.Type

  export const Progress = Event.define({
    type: "session.next.compaction.progress",
    ...options,
    schema: {
      ...Base,
      messageID: SessionMessage.ID,
      generatedChars: NonNegativeInt,
    },
  })
  export type Progress = typeof Progress.Type

  export const Ended = Event.define({
    type: "session.next.compaction.ended",
    ...compactionSettlementOptions,
    schema: {
      ...Base,
      messageID: SessionMessage.ID,
      reason: Started.data.fields.reason,
      text: Schema.String,
      recent: Schema.String,
      prefixSeq: NonNegativeInt,
      prefixHash: Schema.String,
      generatedChars: NonNegativeInt.pipe(optional),
      failure: Schema.String.pipe(optional),
    },
  })
  export type Ended = typeof Ended.Type
}

export namespace RevertEvent {
  export const Staged = Event.define({
    type: "session.next.revert.staged",
    ...options,
    schema: { ...Base, revert: Revert.State },
  })
  export const Cleared = Event.define({ type: "session.next.revert.cleared", ...options, schema: Base })
  export const Committed = Event.define({
    type: "session.next.revert.committed",
    ...options,
    schema: { ...Base, messageID: SessionMessage.ID },
  })
}

export const DurableDefinitions = Event.inventory(
  Completed,
  ExitAccepted,
  EmotionRead,
  Reacted,
  Sounded,
  AgentSwitched,
  ModelSwitched,
  ResponderSwitched,
  StrictSwitched,
  FeatureSwitched,
  TypeSwitched,
  DeviceSwitched,
  PrioritySwitched,
  ControlBindingSwitched,
  Moved,
  Prompted,
  PromptAdmitted,
  PromptCancelled,
  ContextUpdated,
  Synthetic,
  ProviderAttempt.Started,
  ProviderAttempt.Settled,
  ProviderAttempt.Abandoned,
  MessageRecorded,
  Shell.Started,
  Shell.Ended,
  Step.Started,
  Step.Ended,
  Step.Failed,
  Text.Started,
  Text.Progress,
  Text.Ended,
  Tool.Input.Started,
  Tool.Input.Progress,
  Tool.Input.Ended,
  Tool.Called,
  Tool.Progress,
  Tool.Success,
  Tool.Failed,
  Reasoning.Started,
  Reasoning.Progress,
  Reasoning.Ended,
  Compaction.Started,
  Compaction.Granted,
  Compaction.Progress,
  Compaction.Ended,
  RevertEvent.Staged,
  RevertEvent.Cleared,
  RevertEvent.Committed,
)

export const Definitions = Event.inventory(
  Completed,
  ExitAccepted,
  EmotionRead,
  Reacted,
  Sounded,
  AgentSwitched,
  ModelSwitched,
  ResponderSwitched,
  StrictSwitched,
  FeatureSwitched,
  TypeSwitched,
  DeviceSwitched,
  PrioritySwitched,
  ControlBindingSwitched,
  Moved,
  Prompted,
  PromptAdmitted,
  PromptCancelled,
  ContextUpdated,
  Synthetic,
  ProviderAttempt.Started,
  ProviderAttempt.Settled,
  ProviderAttempt.Abandoned,
  MessageRecorded,
  Shell.Started,
  Shell.Ended,
  Step.Started,
  Step.Ended,
  Step.Failed,
  Text.Started,
  Text.Delta,
  Text.Progress,
  Text.Ended,
  Reasoning.Started,
  Reasoning.Delta,
  Reasoning.Progress,
  Reasoning.Ended,
  Tool.Input.Started,
  Tool.Input.Delta,
  Tool.Input.Progress,
  Tool.Input.Ended,
  Tool.Called,
  Tool.Progress,
  Tool.Success,
  Tool.Failed,
  Compaction.Started,
  Compaction.Granted,
  Compaction.Delta,
  Compaction.Progress,
  Compaction.Ended,
  RevertEvent.Staged,
  RevertEvent.Cleared,
  RevertEvent.Committed,
)

type DurableDefinition = (typeof DurableDefinitions)[number]
const durableHead = DurableDefinitions.slice(0, 24) as unknown as readonly [DurableDefinition, ...DurableDefinition[]]
const durableTail = DurableDefinitions.slice(24) as unknown as readonly [DurableDefinition, ...DurableDefinition[]]
const DurableHead = Schema.Union(durableHead, { mode: "oneOf" })
const DurableTail = Schema.Union(durableTail, { mode: "oneOf" })
export const Durable: Schema.toTaggedUnion<"type", readonly [typeof DurableHead, typeof DurableTail]> = Schema.Union(
  [DurableHead, DurableTail],
  { mode: "oneOf" },
)
  .annotate({ identifier: "SessionDurableEvent" })
  .pipe(Schema.toTaggedUnion("type"))
export type DurableEvent = typeof Durable.Type
export const DurableWire: Schema.Codec<DurableEvent, unknown> = Durable

type Definition = (typeof Definitions)[number]
const definitionHead = Definitions.slice(0, 28) as unknown as readonly [Definition, ...Definition[]]
const definitionTail = Definitions.slice(28) as unknown as readonly [Definition, ...Definition[]]
const DefinitionHead = Schema.Union(definitionHead, { mode: "oneOf" })
const DefinitionTail = Schema.Union(definitionTail, { mode: "oneOf" })
export const All: Schema.toTaggedUnion<"type", readonly [typeof DefinitionHead, typeof DefinitionTail]> = Schema.Union(
  [DefinitionHead, DefinitionTail],
  { mode: "oneOf" },
).pipe(Schema.toTaggedUnion("type"))
export type Event = typeof All.Type
export type Type = Event["type"]
