import { castDraft, produce, type WritableDraft } from "immer"
import { Effect } from "effect"
import { SessionEvent } from "./event"
import { SessionMessage } from "./message"
import { stripAutomatedEcho } from "./automated-echo"
import { isNotice } from "./notice"

export type MemoryState = {
  messages: SessionMessage.Message[]
}

export interface Adapter {
  readonly getCurrentAssistant: () => Effect.Effect<SessionMessage.Assistant | undefined>
  readonly getLatestAssistant: () => Effect.Effect<SessionMessage.Assistant | undefined>
  readonly getAssistant: (messageID: SessionMessage.ID) => Effect.Effect<SessionMessage.Assistant | undefined>
  readonly getMessage: (messageID: SessionMessage.ID) => Effect.Effect<SessionMessage.Message | undefined>
  readonly updateMessage: (message: SessionMessage.Message) => Effect.Effect<void>
  readonly getCurrentShell: (callID: string) => Effect.Effect<SessionMessage.Shell | undefined>
  readonly getCompactionStatus: (
    messageID: SessionMessage.ID,
  ) => Effect.Effect<SessionMessage.CompactionStatus | undefined>
  readonly updateAssistant: (assistant: SessionMessage.Assistant) => Effect.Effect<void>
  readonly updateShell: (shell: SessionMessage.Shell) => Effect.Effect<void>
  readonly updateCompaction: (compaction: SessionMessage.Message) => Effect.Effect<void>
  readonly appendMessage: (message: SessionMessage.Message) => Effect.Effect<void>
}

export function memory(state: MemoryState): Adapter {
  const assistantIndex = (messageID: SessionMessage.ID) =>
    state.messages.findLastIndex((message) => message.id === messageID)
  const latestAssistantIndex = () => state.messages.findLastIndex((message) => message.type === "assistant")
  const activeShellIndex = (callID: string) =>
    state.messages.findLastIndex((message) => message.type === "shell" && message.callID === callID)
  const compactionIndex = (messageID: SessionMessage.ID) =>
    state.messages.findLastIndex((message) => message.type === "compaction-status" && message.id === messageID)

  return {
    getCurrentAssistant() {
      return Effect.sync(() => {
        const index = latestAssistantIndex()
        if (index < 0) return
        const assistant = state.messages[index]
        return assistant?.type === "assistant" && !assistant.time.completed ? assistant : undefined
      })
    },
    getLatestAssistant() {
      return Effect.sync(() => {
        const index = latestAssistantIndex()
        const assistant = state.messages[index]
        return assistant?.type === "assistant" ? assistant : undefined
      })
    },
    getAssistant(messageID) {
      return Effect.sync(() => {
        const index = assistantIndex(messageID)
        if (index < 0) return
        const assistant = state.messages[index]
        return assistant?.type === "assistant" ? assistant : undefined
      })
    },
    getCurrentShell(callID) {
      return Effect.sync(() => {
        const index = activeShellIndex(callID)
        if (index < 0) return
        const shell = state.messages[index]
        return shell?.type === "shell" ? shell : undefined
      })
    },
    getCompactionStatus(messageID) {
      return Effect.sync(() => {
        const message = state.messages[compactionIndex(messageID)]
        return message?.type === "compaction-status" ? message : undefined
      })
    },
    updateAssistant(assistant) {
      return Effect.sync(() => {
        const index = assistantIndex(assistant.id)
        if (index < 0) return
        const current = state.messages[index]
        if (current?.type !== "assistant") return
        state.messages[index] = assistant
      })
    },
    updateShell(shell) {
      return Effect.sync(() => {
        const index = activeShellIndex(shell.callID)
        if (index < 0) return
        const current = state.messages[index]
        if (current?.type !== "shell") return
        state.messages[index] = shell
      })
    },
    updateCompaction(compaction) {
      return Effect.sync(() => {
        const index = compactionIndex(compaction.id)
        if (index >= 0) state.messages[index] = compaction
      })
    },
    getMessage(messageID) {
      return Effect.sync(() => state.messages.findLast((message) => message.id === messageID))
    },
    updateMessage(message) {
      return Effect.sync(() => {
        const index = state.messages.findLastIndex((item) => item.id === message.id)
        if (index >= 0) state.messages[index] = message
      })
    },
    appendMessage(message) {
      return Effect.sync(() => {
        state.messages.push(message)
      })
    },
  }
}

export function update(adapter: Adapter, event: SessionEvent.Event) {
  type DraftAssistant = WritableDraft<SessionMessage.Assistant>
  type DraftTool = WritableDraft<SessionMessage.AssistantTool>
  type DraftText = WritableDraft<SessionMessage.AssistantText>
  type DraftReasoning = WritableDraft<SessionMessage.AssistantReasoning>
  type DraftCompaction = WritableDraft<SessionMessage.CompactionStatus>

  const latestTool = (assistant: DraftAssistant | undefined, callID?: string) =>
    assistant?.content.findLast(
      (item): item is DraftTool => item.type === "tool" && (callID === undefined || item.id === callID),
    )

  const latestText = (assistant: DraftAssistant | undefined, textID: string) =>
    assistant?.content.findLast((item): item is DraftText => item.type === "text" && item.id === textID)

  const latestReasoning = (assistant: DraftAssistant | undefined, reasoningID: string) =>
    assistant?.content.findLast((item): item is DraftReasoning => item.type === "reasoning" && item.id === reasoningID)

  const mergeCheckpoint = (current: string, offset: number, delta: string) => {
    if (offset > current.length) return current
    const end = offset + delta.length
    if (current.slice(offset, end) === delta) return current
    return current.slice(0, offset) + delta + current.slice(end)
  }

  const updateOwnedAssistant = (messageID: SessionMessage.ID, recipe: (draft: DraftAssistant) => void) =>
    Effect.gen(function* () {
      const assistant = yield* adapter.getAssistant(messageID)
      if (assistant) yield* adapter.updateAssistant(produce(assistant, recipe))
    })

  const markAcceptedExit = (assistant: SessionMessage.Assistant, result: string, time: typeof event.data.timestamp) =>
    adapter.updateAssistant(
      produce(assistant, (draft) => {
        draft.acceptedExit = { result, time }
      }),
    )

  const updateCompaction = (messageID: SessionMessage.ID, recipe: (draft: DraftCompaction) => void) =>
    Effect.gen(function* () {
      const compaction = yield* adapter.getCompactionStatus(messageID)
      if (compaction) yield* adapter.updateCompaction(produce(compaction, recipe))
    })

  return Effect.gen(function* () {
    yield* SessionEvent.All.match(event, {
      "session.next.agent.switched": (event) => {
        return adapter.appendMessage(
          SessionMessage.AgentSwitched.make({
            id: event.data.messageID,
            type: "agent-switched",
            metadata: event.metadata,
            agent: event.data.agent,
            time: { created: event.data.timestamp },
          }),
        )
      },
      "session.next.model.switched": (event) => {
        return adapter.appendMessage(
          SessionMessage.ModelSwitched.make({
            id: event.data.messageID,
            type: "model-switched",
            metadata: event.metadata,
            model: event.data.model,
            time: { created: event.data.timestamp },
          }),
        )
      },
      "session.next.moved": () => Effect.void,
      "session.next.message.recorded": () => Effect.void,
      "session.next.responder.switched": () => Effect.void,
      "session.next.strict.switched": () => Effect.void,
      "session.next.feature.switched": () => Effect.void,
      "session.next.type.switched": () => Effect.void,
      "session.next.device.switched": () => Effect.void,
      "session.next.priority.switched": () => Effect.void,
      "session.next.control-binding.switched": () => Effect.void,
      "session.next.prompted": (event) => {
        if (isNotice(event.data.messageID))
          return adapter.appendMessage(
            SessionMessage.Synthetic.make({
              sessionID: event.data.sessionID,
              id: event.data.messageID,
              type: "synthetic",
              text: event.data.prompt.text,
              time: { created: event.data.timestamp },
            }),
          )
        const origin = event.data.prompt.origin
        if (origin?.via === "agent" && origin.relation === "peer")
          return adapter.appendMessage(
            SessionMessage.Colleague.make({
              id: event.data.messageID,
              type: "colleague",
              metadata: event.metadata,
              sender: origin.label ?? origin.sessionID ?? "colleague",
              senderSessionID: origin.sessionID,
              turn: origin.turn ?? (origin.announce === true ? "announce" : "ask"),
              text: event.data.prompt.text,
              hops: origin.hops,
              path: origin.path,
              conversation: origin.conversation,
              participants: origin.participants,
              names: origin.names,
              time: { created: event.data.timestamp },
            }),
          )
        return adapter.appendMessage(
          SessionMessage.User.make({
            id: event.data.messageID,
            type: "user",
            metadata: event.metadata,
            text: event.data.prompt.text,
            files: event.data.prompt.files,
            agents: event.data.prompt.agents,
            origin: event.data.prompt.origin,
            time: { created: event.data.timestamp },
          }),
        )
      },
      "session.next.prompt.admitted": () => Effect.void,
      "session.next.prompt.cancelled": () => Effect.void,
      "session.next.context.updated": (event) =>
        adapter.appendMessage(
          SessionMessage.System.make({
            id: event.data.messageID,
            type: "system",
            text: event.data.text,
            time: { created: event.data.timestamp },
          }),
        ),
      "session.next.synthetic": (event) => {
        return adapter.appendMessage(
          SessionMessage.Synthetic.make({
            sessionID: event.data.sessionID,
            text: event.data.text,
            repair: event.data.repair,
            id: event.data.messageID,
            type: "synthetic",
            time: { created: event.data.timestamp },
          }),
        )
      },
      "session.next.provider-attempt.started": () => Effect.void,
      "session.next.provider-attempt.settled": () => Effect.void,
      "session.next.provider-attempt.abandoned": () => Effect.void,
      "session.next.shell.started": (event) => {
        return adapter.appendMessage(
          SessionMessage.Shell.make({
            id: event.data.messageID,
            type: "shell",
            metadata: event.metadata,
            callID: event.data.callID,
            command: event.data.command,
            output: "",
            time: { created: event.data.timestamp },
          }),
        )
      },
      "session.next.shell.ended": (event) => {
        return Effect.gen(function* () {
          const currentShell = yield* adapter.getCurrentShell(event.data.callID)
          if (currentShell) {
            yield* adapter.updateShell(
              produce(currentShell, (draft) => {
                draft.output = event.data.output
                draft.time.completed = event.data.timestamp
              }),
            )
          }
        })
      },
      "session.next.step.started": (event) => {
        return Effect.gen(function* () {
          const currentAssistant = yield* adapter.getCurrentAssistant()
          if (currentAssistant) {
            yield* adapter.updateAssistant(
              produce(currentAssistant, (draft) => {
                draft.time.completed = event.data.timestamp
              }),
            )
          }
          yield* adapter.appendMessage(
            SessionMessage.Assistant.make({
              id: event.data.assistantMessageID,
              type: "assistant",
              agent: event.data.agent,
              model: event.data.model,
              time: { created: event.data.timestamp },
              content: [],
              snapshot: event.data.snapshot ? { start: event.data.snapshot } : undefined,
              prefixCache: event.data.prefixCache,
              context:
                event.data.contextWindow === undefined || event.data.contextEstimate === undefined
                  ? undefined
                  : { window: event.data.contextWindow, estimatedTokens: event.data.contextEstimate, findings: [] },
            }),
          )
        })
      },
      "session.next.step.ended": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          draft.time.completed = event.data.timestamp
          draft.finish = event.data.finish
          draft.tokens = event.data.tokens
          draft.context = castDraft(event.data.context)
          draft.timing = event.data.timing as unknown as typeof draft.timing
          if (event.data.snapshot || event.data.files)
            draft.snapshot = {
              ...draft.snapshot,
              end: event.data.snapshot,
              files: event.data.files ? Array.from(event.data.files) : undefined,
            }
        })
      },
      "session.next.step.failed": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          draft.time.completed = event.data.timestamp
          draft.finish = "error"
          draft.error = event.data.error
        })
      },
      "session.next.text.started": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          draft.content.push(
            castDraft(SessionMessage.AssistantText.make({ type: "text", id: event.data.textID, text: "" })),
          )
        })
      },
      "session.next.text.delta": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          const match = latestText(draft, event.data.textID)
          if (match) match.text += event.data.delta
        })
      },
      "session.next.text.progress": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          const match = latestText(draft, event.data.textID)
          if (match) match.text = mergeCheckpoint(match.text, event.data.offset, event.data.delta)
        })
      },
      "session.next.text.ended": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          const match = latestText(draft, event.data.textID)
          if (match) match.text = stripAutomatedEcho(event.data.text)
        })
      },
      "session.next.tool.input.started": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          draft.content.push(
            castDraft(
              SessionMessage.AssistantTool.make({
                type: "tool",
                id: event.data.callID,
                name: event.data.name,
                time: { created: event.data.timestamp },
                state: SessionMessage.ToolStatePending.make({ status: "pending", input: "" }),
              }),
            ),
          )
        })
      },
      "session.next.tool.input.delta": () => Effect.void,
      "session.next.tool.input.progress": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          const match = latestTool(draft, event.data.callID)
          if (match && match.state.status === "pending")
            match.state.input = mergeCheckpoint(match.state.input, event.data.offset, event.data.delta)
        })
      },
      "session.next.tool.input.ended": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          const match = latestTool(draft, event.data.callID)
          if (match && match.state.status === "pending") match.state.input = event.data.text
        })
      },
      "session.next.tool.called": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          const match = latestTool(draft, event.data.callID)
          if (match) {
            match.provider = event.data.provider
            match.time.ran = event.data.timestamp
            match.state = castDraft(
              SessionMessage.ToolStateRunning.make({
                status: "running",
                input: event.data.input,
                structured: {},
                content: [],
              }),
            )
          }
        })
      },
      "session.next.tool.progress": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          const match = latestTool(draft, event.data.callID)
          if (match && match.state.status === "running") {
            match.state.structured = event.data.structured
            match.state.content = [...event.data.content]
          }
        })
      },
      "session.next.tool.success": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          const match = latestTool(draft, event.data.callID)
          if (match && match.state.status === "running") {
            match.provider = {
              executed: event.data.provider.executed || match.provider?.executed === true,
              metadata: match.provider?.metadata,
              resultMetadata: event.data.provider.metadata,
            }
            match.time.completed = event.data.timestamp
            match.state = castDraft(
              SessionMessage.ToolStateCompleted.make({
                status: "completed",
                input: match.state.input,
                structured: event.data.structured,
                content: [...event.data.content],
                outputPaths: event.data.outputPaths ? [...event.data.outputPaths] : [],
                result: event.data.result,
              }),
            )
          }
        })
      },
      "session.next.tool.failed": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          const match = latestTool(draft, event.data.callID)
          if (match && (match.state.status === "pending" || match.state.status === "running")) {
            match.provider = {
              executed: event.data.provider.executed || match.provider?.executed === true,
              metadata: match.provider?.metadata,
              resultMetadata: event.data.provider.metadata,
            }
            match.time.completed = event.data.timestamp
            match.state = castDraft(
              SessionMessage.ToolStateError.make({
                status: "error",
                error: event.data.error,
                input: typeof match.state.input === "string" ? {} : match.state.input,
                structured: match.state.status === "running" ? match.state.structured : {},
                content: match.state.status === "running" ? match.state.content : [],
                result: event.data.result,
              }),
            )
          }
        })
      },
      "session.next.reasoning.started": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          draft.content.push(
            castDraft(
              SessionMessage.AssistantReasoning.make({
                type: "reasoning",
                id: event.data.reasoningID,
                text: "",
                providerMetadata: event.data.providerMetadata,
                time: { created: event.data.timestamp },
              }),
            ),
          )
        })
      },
      "session.next.reasoning.delta": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          const match = latestReasoning(draft, event.data.reasoningID)
          if (match) match.text += event.data.delta
        })
      },
      "session.next.reasoning.progress": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          const match = latestReasoning(draft, event.data.reasoningID)
          if (match) match.text = mergeCheckpoint(match.text, event.data.offset, event.data.delta)
        })
      },
      "session.next.reasoning.ended": (event) => {
        return updateOwnedAssistant(event.data.assistantMessageID, (draft) => {
          const match = latestReasoning(draft, event.data.reasoningID)
          if (match) {
            match.text = stripAutomatedEcho(event.data.text)
            match.time = { created: match.time?.created ?? event.data.timestamp, completed: event.data.timestamp }
            if (event.data.providerMetadata !== undefined) match.providerMetadata = event.data.providerMetadata
          }
        })
      },
      "session.next.compaction.started": (event) =>
        adapter.appendMessage(
          SessionMessage.CompactionStatus.make({
            id: event.data.messageID,
            type: "compaction-status",
            metadata: event.metadata,
            reason: event.data.reason,
            status: "queued",
            generatedChars: 0,
            time: { created: event.data.timestamp },
          }),
        ),
      "session.next.compaction.granted": (event) =>
        updateCompaction(event.data.messageID, (draft) => {
          if (draft.status === "queued") draft.status = "running"
        }),
      "session.next.compaction.delta": () => Effect.void,
      "session.next.compaction.progress": (event) =>
        updateCompaction(event.data.messageID, (draft) => {
          draft.generatedChars = event.data.generatedChars
        }),
      "session.next.compaction.ended": (event) =>
        Effect.gen(function* () {
          const audit = yield* adapter.getCompactionStatus(event.data.messageID)
          if (!audit) return
          if (event.data.failure !== undefined || event.data.text.trim() === "") {
            yield* updateCompaction(event.data.messageID, (draft) => {
              draft.status = "failed"
              draft.failure = event.data.failure ?? "empty-summary"
              draft.generatedChars = event.data.generatedChars ?? 0
              draft.time.completed = event.data.timestamp
            })
            return
          }
          yield* adapter.updateCompaction(
            SessionMessage.Compaction.make({
              id: audit.id,
              type: "compaction",
              metadata: { ...audit.metadata, ...event.metadata },
              reason: event.data.reason,
              summary: event.data.text,
              recent: event.data.recent,
              generatedChars: event.data.generatedChars ?? event.data.text.length,
              time: { created: audit.time.created, completed: event.data.timestamp },
            }),
          )
        }),
      "session.next.revert.staged": () => Effect.void,
      "session.next.revert.cleared": () => Effect.void,
      "session.next.revert.committed": () => Effect.void,
      "session.next.emotion.read": (event) =>
        updateOwnedAssistant(event.data.messageID, (draft) => {
          draft.emotion = event.data.emotion
          if (event.data.sentences !== undefined) draft.emotions = [...event.data.sentences]
        }),
      "session.next.sounded": (event) =>
        updateOwnedAssistant(event.data.messageID, (draft) => {
          draft.sounds = [...(draft.sounds ?? []), event.data.sound]
        }),
      "session.next.reacted": (event) =>
        Effect.gen(function* () {
          const message = yield* adapter.getMessage(event.data.messageID)
          if (message?.type !== "user" && message?.type !== "assistant") return
          yield* adapter.updateMessage(
            produce(message, (draft) => {
              draft.reactions = event.data.reactions.length === 0 ? undefined : [...event.data.reactions]
            }),
          )
        }),
      "session.next.exit.accepted": (event) =>
        Effect.gen(function* () {
          const assistant = yield* adapter.getAssistant(event.data.messageID)
          if (assistant) yield* markAcceptedExit(assistant, event.data.result, event.data.timestamp)
        }),
      "session.next.completed": (event) =>
        Effect.gen(function* () {
          const assistant = yield* adapter.getLatestAssistant()
          if (assistant && assistant.acceptedExit === undefined)
            yield* markAcceptedExit(
              assistant,
              typeof event.data.result === "string" ? event.data.result : "",
              event.data.timestamp,
            )
        }),
    })
  })
}

export * as SessionMessageUpdater from "./message-updater"
