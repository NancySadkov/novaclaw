import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  For,
  Show,
  Switch,
  Match,
  onCleanup,
  useContext,
  type Accessor,
  type JSX,
} from "solid-js"
import { createStore } from "solid-js/store"
import type {
  LlmToolContent,
  SessionMessage,
  SessionMessageAssistant,
  SessionMessageAssistantReasoning,
  SessionMessageAssistantTool,
  SessionMessageCompaction,
  SessionMessageCompactionStatus,
  SessionMessageColleague,
  SessionMessageShell,
  SessionMessageSynthetic,
  SessionMessageSystem,
  SessionMessageUser,
  SessionStatus,
} from "@novaclaw/sdk/v2"
import { isSteerText, stripSteerProvenance, readerText } from "@novaclaw/core/session/steer-provenance"
import { SummaryText } from "@novaclaw/core/session/summary-text"
import { FELT_PART_PREFIX, isFelt, isNotice, isOutage, isVisceralPart } from "@novaclaw/core/session/notice"
import { visceralRecord } from "../visceral-record"
import { SessionOrigin } from "@novaclaw/core/session/origin"
import { Token } from "@novaclaw/core/util/token"
import { isInFlightAssistant, isOptimistic, unqueuedPending } from "../message-fold"
import { Popover as KobaltePopover } from "@kobalte/core/popover"
import { answerStart, foldClosing, groupTurns, stableGroups, turnIdentity, type TurnGroup } from "../turn-group"
import {
  COMPACTION_STEP,
  CONTEXT_STEP,
  FEEL_STEP,
  NUDGE_STEP,
  REASON_STEP,
  firstStepPartID,
  groupToolRuns,
  toolRunLead,
  toolRunSummary,
  type AssistantFragment,
  type ToolRun,
} from "../tool-runs"
import { foldFaultRuns, type FaultRun } from "../fault-runs"
import { foldNoticeRuns, type NoticeRun } from "../notice-runs"
import { BASE_GENE, combined, keysOfParts, lastOfKind, type StatsIndex, type StatsKey } from "../item-stats"
import { reasoningTokenLabel } from "./reasoning-count"
import { colleagueRow, incomingColleagueRow } from "./colleague-row"
import { toolIcon } from "./tool-icon"
import { toolInputForDisplay } from "./tool-input-preview"
import { fileMutationDisplayPaths } from "./tool-file-path"
import { Markdown } from "../../components/markdown"
import {
  foldOpenDefault,
  type ReasoningFoldMode,
} from "../reasoning-fold"
import { turnIsRunning, turnOutcome } from "./turn-receipt"
import { EXIT_PART, writtenAnswer } from "../answer-text"
import { BasicToolV2 } from "./basic-tool-v2"
import { UserAttachments } from "./user-attachments"
import { TurnSounds } from "./turn-sounds"
import { ToolErrorCardV2 } from "./tool-error-card-v2"
import {
  sessionErrorDisplay,
  sessionErrorDiagnostic,
  sessionErrorHeadline,
  type SessionErrorDisplay,
} from "@novaclaw/core/session/session-error"
import { useI18n, type UiI18n } from "@novaclaw/ui/context/i18n"
import { selectTranscriptMessages } from "../transcript-view"
import { messageTime } from "../message-time"
import { commandElapsed, shellActionTitle, toolTimeoutMs } from "../shell-card"
import {
  attemptLabel,
  completedRunSeconds,
  currentPhase,
  detailLabel,
  elapsedMs,
  longStageNote,
  phaseLabel,
  recallNote,
  seconds,
  type TurnTiming,
} from "./turn-receipt"


type FoldModes = { reasoning: ReasoningFoldMode; tool: ReasoningFoldMode }
const defaultFoldModes: Accessor<FoldModes> = () => ({ reasoning: "collapsed", tool: "collapsed" })
const ReasoningFoldContext = createContext<Accessor<FoldModes>>(defaultFoldModes)

interface ToolFoldState {
  readonly get: (key: string) => boolean | undefined
  readonly set: (key: string, open: boolean) => void
}
const NO_TOOL_FOLD: ToolFoldState = { get: () => undefined, set: () => {} }
const ToolFoldContext = createContext<Accessor<ToolFoldState>>(() => NO_TOOL_FOLD)
const sessionToolFolds = new Map<string, Accessor<ToolFoldState>>()

function createToolFold(key: string | undefined, local: Accessor<ToolFoldState>): Accessor<ToolFoldState> {
  if (!key) return local
  const existing = sessionToolFolds.get(key)
  if (existing) return existing
  const state = () => local()
  sessionToolFolds.set(key, state)
  return state
}

function useFaultText() {
  const i18n = useI18n()
  return (fault: SessionErrorDisplay): string => sessionErrorHeadline(fault, i18n.t)
}

function MessageTimestamp(props: { created: unknown }) {
  const i18n = useI18n()
  const stamp = createMemo(() => messageTime({ created: props.created, locale: i18n.locale() }))
  return (
    <Show when={stamp()}>
      {(value) => (
        <time data-slot="native-msg-time" dateTime={value().iso} title={value().full}>
          {value().label}
        </time>
      )}
    </Show>
  )
}

type TranscriptActions = {
  agentName?: (agentID: string) => string | undefined
  onReplyColleague?: (messageID: string, text: string, replyID: string) => void | Promise<void>
  onRevert?: (messageID: string) => void
  onRetry?: (messageID: string) => void | Promise<void>
  onChooseModel?: () => void
  onUnpinDevice?: (sessionID: string) => void | Promise<void>
  onStopCommand?: (callID: string, reason: string) => void | Promise<void>
  onSpeak?: (messageID: string, text: string) => void
  speakingMessageID?: string
  onLike?: (messageID: string) => void
  shown?: (messageID: string, part: number, text: string) => { readonly text: string; readonly pending: boolean }
}
const TranscriptActionsContext = createContext<Accessor<TranscriptActions>>(() => ({}))
const ItemStatsContext = createContext<Accessor<StatsIndex | undefined>>(() => undefined)

const useAgentName = () => {
  const actions = useContext(TranscriptActionsContext)
  return (agentID: string, names?: Readonly<Record<string, string>>): string =>
    actions().agentName?.(agentID) ?? names?.[agentID] ?? agentID
}
const TranscriptMessagesContext = createContext<Accessor<readonly SessionMessage[]>>(() => [])
const TranscriptDirectoryContext = createContext<Accessor<string | undefined>>(() => undefined)
type ActiveToolWork = { toolID: string; timing: TurnTiming; tokens?: string; runStartedAt?: number }
type ToolContextValue = { maxTimeoutMs?: number; active?: ActiveToolWork; commandTiming: boolean }
const ToolContext = createContext<Accessor<ToolContextValue>>(() => ({ commandTiming: true }))

function imageAttachmentsForCurrentRun(messages: readonly SessionMessage[]): number {
  const prompt = messages.findLast((message) => message.type === "user" && !isSteerText(message.text))
  return prompt?.type === "user" ? (prompt.files?.filter((file) => file.mime.startsWith("image/")).length ?? 0) : 0
}

export function NativeTranscript(props: {
  agentName?: (agentID: string) => string | undefined
  onReplyColleague?: (messageID: string, text: string, replyID: string) => void | Promise<void>
  messages: readonly SessionMessage[]
  class?: string
  reasoningFold?: ReasoningFoldMode
  toolFold?: ReasoningFoldMode
  developer?: boolean
  onRevert?: (messageID: string) => void
  onRetry?: (messageID: string) => void | Promise<void>
  onChooseModel?: () => void
  onUnpinDevice?: (sessionID: string) => void | Promise<void>
  onStopCommand?: (callID: string, reason: string) => void | Promise<void>
  onSpeak?: (messageID: string, text: string) => void
  speakingMessageID?: string
  onLike?: (messageID: string) => void
  shown?: (messageID: string, part: number, text: string) => { readonly text: string; readonly pending: boolean }
  onCancelQueued?: (messageID: string) => void | Promise<void>
  onEditQueued?: (messageID: string, text: string) => void | Promise<void>
  status?: SessionStatus
  executionOpen?: boolean
  waitLabel?: string
  directory?: string
  liveGeneratedTokens?: number
  maxToolTimeoutMs?: number
  showCommandTiming?: boolean
  foldStateKey?: string
  itemStats?: StatsIndex
  pending?: readonly {
    id: string
    text: string
    editable: boolean
    delivery?: string
    origin?: {
      via: string
      sessionID?: string
      label?: string
      relation?: string
      turn?: "ask" | "answer" | "announce"
      announce?: boolean
      names?: Readonly<Record<string, string>>
    }
  }[]
}) {
  const i18n = useI18n()
  const agentName = (agentID: string, names?: Readonly<Record<string, string>>): string =>
    props.agentName?.(agentID) ?? names?.[agentID] ?? agentID
  const [toolFoldState, setToolFoldState] = createStore<Record<string, boolean>>({})
  const localToolFold = () => ({
    get: (key: string) => toolFoldState[key],
    set: (key: string, open: boolean) => setToolFoldState(key, open),
  })
  const toolFold = createToolFold(props.foldStateKey, localToolFold)
  const queuedIDs = createMemo(() => new Set((props.pending ?? []).map((item) => item.id)))
  const visible = createMemo(() =>
    selectTranscriptMessages(props.messages).filter(
      (message) => !(isOptimistic(message) && queuedIDs().has(message.id)),
    ),
  )
  const hasOpenAssistant = createMemo(() => visible().some(isInFlightAssistant))
  const turns = createMemo<readonly TurnGroup<SessionMessage>[]>((previous) =>
    stableGroups(
      previous ?? [],
      groupTurns(
        visible(),
        (message) => message.type === "colleague" || (message.type === "user" && !isSteerText(message.text)),
        (message) => message.type === "assistant" && message.acceptedExit !== undefined,
      ),
    ),
  )
  const turnsByKey = createMemo(() => new Map(turns().map((group) => [turnIdentity(group), group])))
  const turnKeys = createMemo(() => turns().map(turnIdentity))
  const busy = createMemo(() => turnIsRunning(props.status?.type, props.executionOpen))
  const liveTiming = createMemo(() => (props.status?.type === "busy" ? props.status.timing : undefined))
  const waitNotice = createMemo(() => {
    const status = props.status
    return status?.type === "retry" || status?.type === "waiting" ? status.message : undefined
  })
  const activeToolID = createMemo(() => {
    const messages = visible()
    for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
      const message = messages[messageIndex]!
      if (message.type !== "assistant") continue
      for (let partIndex = message.content.length - 1; partIndex >= 0; partIndex--) {
        const part = message.content[partIndex]!
        if (part.type === "tool" && (part.state.status === "pending" || part.state.status === "running")) return part.id
      }
      return undefined
    }
    return undefined
  })
  const liveTokens = createMemo(() => {
    const runTotal = props.liveGeneratedTokens
    if (typeof runTotal === "number" && Number.isFinite(runTotal) && runTotal > 0) return `~${Math.floor(runTotal)}`
    const open = visible().find((message) => message.type === "assistant" && !message.time.completed)
    if (open?.type !== "assistant") return undefined
    const text = open.content
      .map((part) => {
        if (part.type === "text" || part.type === "reasoning") return part.text
        if (part.state.status === "pending") return part.state.input
        try {
          return JSON.stringify(part.state.input)
        } catch {
          return ""
        }
      })
      .join("")
    return text.length === 0 ? undefined : reasoningTokenLabel(undefined, text)
  })
  let runStart: number | undefined
  const runStartedAt = createMemo(() => {
    if (props.status?.type !== "busy") {
      runStart = undefined
      return undefined
    }
    runStart ??= props.status.timing?.startedAt ?? Date.now()
    return runStart
  })
  const activeToolWork = createMemo<ActiveToolWork | undefined>(() => {
    const toolID = activeToolID()
    const timing = liveTiming()
    if (!toolID || !timing) return undefined
    return { toolID, timing, tokens: liveTokens(), runStartedAt: runStartedAt() }
  })
  return (
    <ToolFoldContext.Provider value={toolFold}>
      <ReasoningFoldContext.Provider
        value={() => ({
          reasoning: props.reasoningFold ?? "collapsed",
          tool: props.toolFold ?? props.reasoningFold ?? "collapsed",
        })}
      >
        <TranscriptDirectoryContext.Provider value={() => props.directory}>
          <ToolContext.Provider
            value={() => ({
              maxTimeoutMs: props.maxToolTimeoutMs,
              active: activeToolWork(),
              commandTiming: props.showCommandTiming ?? true,
            })}
          >
            <TranscriptMessagesContext.Provider value={() => props.messages}>
              <ItemStatsContext.Provider value={() => props.itemStats}>
              <TranscriptActionsContext.Provider
                value={() => ({
                  agentName: props.agentName,
                  onRevert: props.onRevert,
                  onRetry: props.onRetry,
                  onReplyColleague: props.onReplyColleague,
                  onChooseModel: props.onChooseModel,
                  onUnpinDevice: props.onUnpinDevice,
                  onStopCommand: props.onStopCommand,
                  onSpeak: props.onSpeak,
                  speakingMessageID: props.speakingMessageID,
                  onLike: props.onLike,
                  shown: props.shown,
                })}
              >
                <div data-component="native-transcript" class={props.class}>
                  <For each={turnKeys()}>
                    {(key, index) => {
                      const group = () => turnsByKey().get(key)
                      return (
                        <Show when={group()}>
                          {(current) => (
                            <Turn
                              group={current()}
                              developer={props.developer}
                              liveTiming={liveTiming() !== undefined}
                              busy={busy() && !current().completed && index() === turnKeys().length - 1}
                            />
                          )}
                        </Show>
                      )
                    }}
                  </For>
                  {/* Only prompts the transcript is not already showing — see `unqueuedPending`. Both lists hold
              the first prompt of a session while it waits for the runner. */}
                  <For each={unqueuedPending(props.pending, props.messages)}>
                    {(item) =>
                      item.origin?.via === "agent" && item.origin.relation === "peer" ? (
                        <QueuedColleagueMessage
                          id={item.id}
                          text={item.text}
                          sender={
                            item.origin.label === undefined
                              ? i18n.t("ui.transcript.colleague.unknown")
                              : agentName(item.origin.label, item.origin.names)
                          }
                          turn={item.origin.turn ?? (item.origin.announce === true ? "announce" : "ask")}
                        />
                      ) : (
                        <QueuedMessage
                          id={item.id}
                          text={item.text}
                          onCancel={props.onCancelQueued}
                          onEdit={item.editable ? props.onEditQueued : undefined}
                        />
                      )
                    }
                  </For>
                  <Show
                    when={liveTiming()}
                    fallback={
                      <Show
                        when={
                          !activeToolID() &&
                          ((busy() && !hasOpenAssistant() && props.waitLabel) ||
                            (props.status?.type === "busy" && !hasOpenAssistant()))
                        }
                      >
                        <div data-slot="native-provider-status" role="status" aria-live="polite">
                          <span data-slot="native-working-dot" aria-hidden="true" />
                          <span>{props.waitLabel ?? i18n.t("ui.transcript.working")}</span>
                        </div>
                      </Show>
                    }
                  >
                    {(timing) => (
                      <LiveWorking
                        timing={timing()}
                        developer={props.developer}
                        runStartedAt={runStartedAt()}
                        tokens={liveTokens()}
                      />
                    )}
                  </Show>
                  <Show when={waitNotice()}>
                    {(message) => (
                      <div data-slot="native-provider-status" role="status" aria-live="polite">
                        <span data-slot="native-working-dot" aria-hidden="true" />
                        <span>{message()}</span>
                      </div>
                    )}
                  </Show>
                </div>
              </TranscriptActionsContext.Provider>
              </ItemStatsContext.Provider>
            </TranscriptMessagesContext.Provider>
          </ToolContext.Provider>
        </TranscriptDirectoryContext.Provider>
      </ReasoningFoldContext.Provider>
    </ToolFoldContext.Provider>
  )
}

function Turn(props: {
  group: TurnGroup<SessionMessage>
  developer?: boolean
  liveTiming?: boolean
  busy?: boolean
}) {
  const i18n = useI18n()
  const actions = useContext(TranscriptActionsContext)
  const body = () => props.group.body
  const running = () => !props.group.completed && (props.busy || body().some(isInFlightAssistant))
  const closing = () => {
    const tail = body().at(-1)
    return tail?.type === "assistant" ? tail : undefined
  }
  const split = () => {
    const message = closing()
    return message
      ? answerStart(message.content.map((p) => (p.type === "text" ? { ...p, text: readerText(p.text) } : p)))
      : 0
  }
  const hasAnswer = () => {
    const message = closing()
    return message !== undefined && split() < message.content.length
  }
  const hasWork = () => body().length > 1 || split() > 0
  const outcome = () =>
    running() || !props.group.completed || hasAnswer()
      ? undefined
      : turnOutcome({ toolCount: toolCount(), acceptedExit: closing()?.acceptedExit })
  const foldsClosing = () =>
    foldClosing({
      closing: closing(),
      running: running(),
      completed: props.group.completed,
      hasWork: hasWork(),
      hasAnswer: hasAnswer(),
      outcome: outcome(),
    })
  const toolCount = () =>
    body().reduce(
      (total, message) =>
        message.type === "assistant" ? total + message.content.filter((part) => part.type === "tool").length : total,
      0,
    )
  const doneIn = () => {
    const firstAssistant = body().find((message) => message.type === "assistant")
    const startedAt = props.group.lead?.time.created ?? firstAssistant?.time.created
    return completedRunSeconds(startedAt, closing()?.time.completed)
  }
  const toolFoldState = useContext(ToolFoldContext)
  const turnKey = () => {
    const leadID = (props.group.lead as { id?: string } | undefined)?.id
    const firstID = (body()[0] as { id?: string } | undefined)?.id
    return `w:${leadID ?? firstID ?? "leading"}`
  }
  const innerExplicitOpen = () => {
    const fold = toolFoldState()
    for (const message of body()) {
      if (message.type !== "assistant") continue
      for (const part of message.content) {
        if (part.type !== "tool" && part.type !== "reasoning") continue
        const own = part.type === "tool" ? `t:${part.id}` : reasoningFoldKey(message.id, part.id)
        if (fold.get(own) === true || fold.get(`g:${message.id}:${part.id}`) === true) return true
      }
    }
    return false
  }
  const workStats = () =>
    body().flatMap((message) =>
      message.type !== "assistant"
        ? []
        : keysOfParts(message.id, message === closing() ? message.content.slice(0, split()) : message.content),
    )
  const workOpen = () => toolFoldState().get(turnKey()) ?? innerExplicitOpen() ?? false
  const toggleWork = (event: Event) => {
    event.preventDefault()
    toolFoldState().set(turnKey(), !workOpen())
  }
  return (
    <div data-slot="native-turn">
      <Show when={props.group.lead}>
        {(lead) => <NativeMessage message={lead()} developer={props.developer} liveTiming={props.liveTiming} />}
      </Show>
      <Show
        when={foldsClosing()}
        keyed
        fallback={<MessageSequence messages={body()} developer={props.developer} liveTiming={props.liveTiming} />}
      >
        {(closingMessage) => (
          <>
            <details data-slot="native-turn-work" open={workOpen() || undefined}>
              <summary onClick={toggleWork}>
                {/* The flex lives HERE, not on <summary> — see the css note; flexing the summary drops
                the native triangle, which is what left this fold without one. */}
                <span data-slot="native-turn-work-summary">
                  <span data-slot="native-turn-work-label">
                    <Show when={doneIn()} fallback={i18n.t("ui.transcript.done")}>
                      {(time) => i18n.t("ui.transcript.doneIn", { time: time() })}
                    </Show>
                  </span>
                  <ItemStats keys={workStats()} />
                </span>
              </summary>
              <div data-slot="native-turn-work-body">
                <MessageSequence
                  messages={body()}
                  developer={props.developer}
                  liveTiming={props.liveTiming}
                  workOnlyID={closingMessage.id}
                />
              </div>
            </details>
            <Show
              when={outcome()}
              fallback={
                <AssistantMessage
                  message={closingMessage}
                  developer={props.developer}
                  liveTiming={props.liveTiming}
                  half="answer"
                />
              }
            >
              {(line) => {
                const shown = () => actions().shown?.(closingMessage.id, EXIT_PART, line()) ?? { text: line(), pending: false }
                return (
                <div data-slot="native-turn-outcome">
                  <Show when={shown().text.trim()}>
                    <Markdown text={shown().text} cacheKey={`${closingMessage.id}:outcome`} streaming={shown().pending} />
                  </Show>
                  <Show when={shown().pending}>
                    <div data-slot="native-voice-pending" aria-live="polite">
                      <span data-slot="native-voice-pending-dot" aria-hidden="true" />
                      <span>{i18n.t("ui.transcript.recording")}</span>
                    </div>
                  </Show>
                  <AnswerActions
                    messageID={closingMessage.id}
                    text={line()}
                    created={closingMessage.time.created}
                    reactions={closingMessage.reactions}
                    timing={firstStepPartID(closingMessage.content) === undefined ? closingMessage.timing : undefined}
                    stats={[{ messageID: closingMessage.id, channel: "you" }]}
                  />
                </div>
                )
              }}
            </Show>
          </>
        )}
      </Show>
      <TurnSounds messages={body()} />
    </div>
  )
}

type ReactionEntry = { readonly emoji: string; readonly by: "agent" | "owner" }

function Reactions(props: { reactions?: readonly ReactionEntry[]; label: (entry: ReactionEntry) => string }) {
  return (
    <Show when={props.reactions?.length}>
      <div data-slot="native-reactions">
        <For each={props.reactions}>
          {(entry) => (
            <span data-slot="native-reaction" data-by={entry.by} title={props.label(entry)} aria-label={props.label(entry)}>
              {entry.emoji}
            </span>
          )}
        </For>
      </div>
    </Show>
  )
}

function AnswerActions(props: {
  messageID: string
  text: string
  created: number
  reactions?: readonly ReactionEntry[]
  timing?: TurnTiming
  stats?: readonly StatsKey[]
}) {
  const i18n = useI18n()
  const actions = useContext(TranscriptActionsContext)
  const speaking = () => actions().speakingMessageID === props.messageID
  const liked = () => (props.reactions ?? []).some((entry) => entry.by === "owner")
  return (
    <div data-slot="native-msg-actions">
      <Reactions
        reactions={props.reactions?.filter((entry) => entry.by === "agent")}
        label={(entry) => i18n.t("ui.message.reactedByColleague", { emoji: entry.emoji })}
      />
      <button
        type="button"
        data-slot="native-copy"
        aria-label={i18n.t("ui.message.copyMessage")}
        onClick={() => void navigator.clipboard?.writeText(props.text)}
      >
        {i18n.t("ui.message.copy")}
      </button>
      <Show when={actions().onSpeak}>
        <button
          type="button"
          data-slot="native-speak"
          data-speaking={speaking()}
          aria-label={i18n.t(speaking() ? "ui.message.stopSpeaking" : "ui.message.speakMessage")}
          aria-pressed={speaking()}
          onClick={() => actions().onSpeak?.(props.messageID, props.text)}
        >
          {i18n.t(speaking() ? "ui.message.stop" : "ui.message.speak")}
        </button>
      </Show>
      <Show when={actions().onLike}>
        <button
          type="button"
          data-slot="native-like"
          data-liked={liked()}
          aria-label={i18n.t(liked() ? "ui.message.unlikeMessage" : "ui.message.likeMessage")}
          aria-pressed={liked()}
          onClick={() => actions().onLike?.(props.messageID)}
        >
          {liked() ? `${i18n.t("ui.message.liked")} 👍` : i18n.t("ui.message.like")}
        </button>
      </Show>
      <ItemStats keys={props.stats ?? []} />
      <StepProfile timing={props.timing} />
      <MessageTimestamp created={props.created} />
    </div>
  )
}

function MessageSequence(props: {
  messages: readonly SessionMessage[]
  developer?: boolean
  liveTiming?: boolean
  workOnlyID?: string
}) {
  const rows = createMemo(
    () =>
      new Map(
        foldNoticeRuns(foldFaultRuns(groupToolRuns(props.messages, props.workOnlyID))).map((row) => [row.key, row]),
      ),
  )
  return (
    <For each={[...rows().keys()]}>
      {(key) => {
        const row = () => rows().get(key)
        const tools = createMemo(() => {
          const value = row()
          return value?.kind === "tools" ? value : undefined
        })
        const faults = createMemo(() => {
          const value = row()
          return value?.kind === "faults" ? value : undefined
        })
        const notices = createMemo(() => {
          const value = row()
          return value?.kind === "notices" ? value : undefined
        })
        const assistant = createMemo(() => {
          const value = row()
          return value?.kind === "assistant" ? value.fragment : undefined
        })
        const message = createMemo(() => {
          const value = row()
          return value?.kind === "message" ? value.message : undefined
        })
        return (
          <Switch>
            <Match when={tools()}>
              {(run) => <ToolRunGroup run={run()} developer={props.developer} liveTiming={props.liveTiming} />}
            </Match>
            <Match when={faults()}>
              {(run) => <FaultFold run={run()} developer={props.developer} liveTiming={props.liveTiming} />}
            </Match>
            <Match when={notices()}>
              {(run) => <NoticeFold run={run()} />}
            </Match>
            <Match when={assistant()}>
              {(fragment) => (
                <AssistantSlice fragment={fragment()} developer={props.developer} liveTiming={props.liveTiming} />
              )}
            </Match>
            <Match when={message()}>
              {(message) => (
                <NativeMessage message={message()} developer={props.developer} liveTiming={props.liveTiming} />
              )}
            </Match>
          </Switch>
        )
      }}
    </For>
  )
}

function AssistantSlice(props: { fragment: AssistantFragment; developer?: boolean; liveTiming?: boolean }) {
  return (
    <AssistantMessage
      message={props.fragment.message}
      content={props.fragment.content}
      chrome={props.fragment.chrome}
      receipt={props.fragment.receipt}
      developer={props.developer}
      liveTiming={props.liveTiming}
    />
  )
}

function ToolRunGroup(props: { run: ToolRun; developer?: boolean; liveTiming?: boolean }) {
  const i18n = useI18n()
  const folds = useContext(ToolFoldContext)
  const foldMode = useContext(ReasoningFoldContext)
  const actions = useContext(TranscriptActionsContext)
  const stepName = useStepName()
  const leadRecording = () =>
    props.run.fragments.some(
      (fragment) =>
        fragment.lead &&
        fragment.content.some(
          (part) =>
            part.type === "text" &&
            actions().shown?.(fragment.message.id, fragment.message.content.indexOf(part), readerText(part.text))
              .pending === true,
        ),
    )
  const running = () =>
    props.run.tools.some((part) => part.state.status === "pending" || part.state.status === "running") ||
    props.run.entries.some(
      (entry) =>
        entry.kind === "message" && entry.message.type === "compaction-status" && entry.message.status !== "failed",
    )
  const open = () => {
    const stored = folds().get(props.run.key)
    if (stored !== undefined) return stored
    if (props.run.tools.some((part) => folds().get(`t:${part.id}`) === true)) return true
    return foldOpenDefault(foldMode().tool)
  }
  const byKey = createMemo(() => new Map(props.run.entries.map((entry) => [entry.key, entry])))
  return (
    <details data-slot="native-tool-run" open={open() || undefined}>
      <summary
        onClick={(event) => {
          event.preventDefault()
          folds().set(props.run.key, !open())
        }}
      >
        <span data-slot="native-tool-run-summary">
          <Show
            when={toolRunLead(props.run, (messageID, part, text) => actions().shown?.(messageID, part, text).text ?? text)}
          >
            {(lead) => (
              <span data-slot="native-tool-run-lead">
                {lead()}
                {" "}
              </span>
            )}
          </Show>
          <Show when={leadRecording()}>
            <span data-slot="native-voice-pending" aria-live="polite">
              <span data-slot="native-voice-pending-dot" aria-hidden="true" />
              <span>{i18n.t("ui.transcript.recording")}</span>
            </span>
          </Show>
          <span data-slot="native-tool-run-tools">
            {i18n.t("ui.transcript.usedTools")} {toolRunSummary(props.run.steps, stepName)}
          </span>
          <ItemStats keys={props.run.fragments.flatMap((fragment) => keysOfParts(fragment.message.id, fragment.content))} />
          <Show when={running()}>
            <span data-slot="native-working-dot" role="status" aria-label={i18n.t("ui.transcript.working")} />
          </Show>
        </span>
      </summary>
      <div data-slot="native-tool-run-body">
        <For each={[...byKey().keys()]}>
          {(key) => {
            const entry = () => byKey().get(key)
            const fragment = createMemo(() => {
              const value = entry()
              return value?.kind === "fragment" ? value.fragment : undefined
            })
            const message = createMemo(() => {
              const value = entry()
              return value?.kind === "message" ? value.message : undefined
            })
            return (
              <Switch>
                <Match when={fragment()}>
                  {(value) => <AssistantSlice fragment={value()} developer={props.developer} liveTiming={props.liveTiming} />}
                </Match>
                <Match when={message()}>
                  {(value) => <NativeMessage message={value()} developer={props.developer} liveTiming={props.liveTiming} />}
                </Match>
              </Switch>
            )
          }}
        </For>
      </div>
    </details>
  )
}

function useStepName() {
  const i18n = useI18n()
  const named: Readonly<Record<string, string>> = {
    [REASON_STEP]: "ui.transcript.step.reason",
    [NUDGE_STEP]: "ui.transcript.steer",
    [FEEL_STEP]: "ui.transcript.felt",
    [CONTEXT_STEP]: "ui.transcript.context",
    [COMPACTION_STEP]: "ui.transcript.step.compaction",
  }
  return (step: string): string => {
    const key = named[step]
    return key === undefined
      ? step.charAt(0).toUpperCase() + step.slice(1).replaceAll("_", " ")
      : i18n.t(key as Parameters<typeof i18n.t>[0])
  }
}

function FaultFold(props: { run: FaultRun; developer?: boolean; liveTiming?: boolean }) {
  const i18n = useI18n()
  const folds = useContext(ToolFoldContext)
  const faultText = useFaultText()
  const open = () => folds().get(props.run.key) ?? false
  const newest = createMemo(() => props.run.fragments.at(-1))
  const fault = () => sessionErrorDisplay(props.run.fragments[0]!.message.error)
  const outage = () => {
    const first = props.run.fragments[0]!.message.time.created
    const last = newest()?.message.time.completed ?? newest()?.message.time.created
    return completedRunSeconds(first, last)
  }
  return (
    <details data-slot="native-fault-fold" open={open() || undefined}>
      <summary
        onClick={(event) => {
          event.preventDefault()
          folds().set(props.run.key, !open())
        }}
      >
        <span data-slot="native-fault-fold-summary">
          <span data-slot="native-fault-fold-headline">{faultText(fault())}</span>
          <span data-slot="native-fault-fold-count">
            {i18n.plural("ui.transcript.error.attempts", props.run.fragments.length)}
          </span>
          <Show when={outage()}>
            {(time) => (
              <span data-slot="native-fault-fold-outage">{i18n.t("ui.transcript.error.outage", { time: time() })}</span>
            )}
          </Show>
        </span>
      </summary>
      <div data-slot="native-fault-fold-body">
        <ol data-slot="native-fault-attempts">
          <For each={props.run.fragments}>
            {(fragment) => (
              <li>
                <MessageTimestamp created={fragment.message.time.created} />
                {/* 🔴 WHICH MODEL this attempt ran on. The fold groups one outage chain across
                    endpoints (a local try then a substitute), so the address is no longer in the
                    fold's KEY — it is named here, per attempt, where a failover chain is readable as
                    a sequence rather than as a column of identical cards. */}
                <span data-slot="native-fault-attempt-model">
                  {String(fragment.message.model.providerID)}/{String(fragment.message.model.id)}
                </span>
                <Show when={sessionErrorDisplay(fragment.message.error).detail}>
                  {(detail) => <span data-slot="native-fault-attempt-detail">{detail()}</span>}
                </Show>
              </li>
            )}
          </For>
        </ol>
        <Show when={newest()}>
          {(fragment) => (
            <AssistantSlice fragment={fragment()} developer={props.developer} liveTiming={props.liveTiming} />
          )}
        </Show>
      </div>
    </details>
  )
}

function NoticeFold(props: { run: NoticeRun }) {
  const folds = useContext(ToolFoldContext)
  const open = () => folds().get(props.run.key) ?? false
  const first = () => props.run.messages[0]!
  const last = () => props.run.messages.at(-1)!
  const span = () => completedRunSeconds(first().time.created, last().time.created)
  return (
    <details data-slot="native-notice-fold" open={open() || undefined}>
      <summary
        onClick={(event) => {
          event.preventDefault()
          folds().set(props.run.key, !open())
        }}
      >
        <span data-slot="native-notice-fold-summary">
          <span data-slot="native-notice-fold-headline">{first().text}</span>
          <span data-slot="native-notice-fold-count">×{props.run.messages.length}</span>
          <Show when={span()}>
            {(time) => <span data-slot="native-notice-fold-outage">{time()}</span>}
          </Show>
        </span>
      </summary>
      <div data-slot="native-notice-fold-body">
        <ol data-slot="native-notice-fold-attempts">
          <For each={props.run.messages}>
            {(message) => (
              <li>
                <MessageTimestamp created={message.time.created} />
              </li>
            )}
          </For>
        </ol>
      </div>
    </details>
  )
}

function NativeMessage(props: { message: SessionMessage; developer?: boolean; liveTiming?: boolean }) {
  return (
    <Switch>
      <Match when={props.message.type === "user" && props.message}>
        {(m) => (
          <Show
            when={!isNotice(m().id)}
            fallback={
              <SteerMessage text={m().text} cacheKey={m().id} files={m().files} />
            }
          >
            <Show
              when={!isSteerText(m().text)}
              fallback={
                <SteerMessage text={stripSteerProvenance(m().text)} cacheKey={`${m().id}:steer`} files={m().files} />
              }
            >
              <UserMessage message={m()} />
            </Show>
          </Show>
        )}
      </Match>
      <Match when={props.message.type === "assistant" && props.message}>
        {(m) => <AssistantMessage message={m()} developer={props.developer} liveTiming={props.liveTiming} />}
      </Match>
      <Match when={props.message.type === "colleague" && props.message}>
        {(m) => <ColleagueMessage message={m() as SessionMessageColleague} />}
      </Match>
      <Match when={props.message.type === "shell" && props.message}>{(m) => <ShellMessage message={m()} />}</Match>
      <Match when={props.message.type === "system" && props.message}>
        {(m) => <NoticeMessage kind="system" text={m().text} messageID={m().id} />}
      </Match>
      <Match when={props.message.type === "synthetic" && props.message}>
        {(m) => {
          const message = m() as SessionMessageSynthetic
          if (isFelt(message.id)) return <FeltMessage id={message.id} text={message.text} />
          if (isNotice(message.id)) return <SteerMessage text={message.text} cacheKey={message.id} />
          if (isOutage(message.id)) return <SteerMessage text={message.text} cacheKey={message.id} />
          if (isSteerText(message.text))
            return <SteerMessage text={stripSteerProvenance(message.text)} cacheKey={`${message.id}:steer`} />
          return (
            <NoticeMessage
              kind="synthetic"
              text={message.text}
              messageID={message.id}
              sessionID={message.sessionID}
              repair={message.repair}
            />
          )
        }}
      </Match>
      <Match when={props.message.type === "compaction" && props.message}>
        {(m) => <CompactionMessage message={m()} />}
      </Match>
      <Match when={props.message.type === "compaction-status" && props.message}>
        {(m) => <CompactionMessage message={m()} />}
      </Match>
      {/* agent-switched / model-switched are internal state events — not shown to the user (they read
          as debug noise like "Switched to agent build"). The events stay in the durable log. */}
    </Switch>
  )
}

function QueuedMessage(props: {
  id: string
  text: string
  onCancel?: (messageID: string) => void | Promise<void>
  onEdit?: (messageID: string, text: string) => void | Promise<void>
}) {
  const i18n = useI18n()
  return (
    <div data-slot="native-user" data-queued="true">
      <div data-slot="native-user-bubble">
        <Show when={props.text.trim()}>
          <Markdown text={props.text} cacheKey={`${props.id}:queued`} />
        </Show>
        <div data-slot="native-user-queued" aria-live="polite">
          <span data-slot="native-user-queued-dot" aria-hidden="true" />
          <span>{i18n.t("ui.transcript.queued")}</span>
        </div>
      </div>
      <Show when={props.onCancel || props.onEdit}>
        <div data-slot="native-msg-actions">
          <Show when={props.onEdit}>
            <button
              type="button"
              data-slot="native-queued-edit"
              onClick={() => void props.onEdit?.(props.id, props.text)}
            >
              {i18n.t("ui.transcript.queued.edit")}
            </button>
          </Show>
          <Show when={props.onCancel}>
            <button type="button" data-slot="native-queued-cancel" onClick={() => void props.onCancel?.(props.id)}>
              {i18n.t("ui.transcript.queued.cancel")}
            </button>
          </Show>
        </div>
      </Show>
    </div>
  )
}

function FeltMessage(props: { id: string; text: string; timing?: TurnTiming }) {
  const i18n = useI18n()
  return (
    <BasicToolV2
      data-slot="native-felt"
      status="completed"
      trigger={{
        icon: toolIcon("feel"),
        title: i18n.t("ui.transcript.felt"),
        subtitle: props.text,
        action: <StepProfile timing={props.timing} />,
      }}
    />
  )
}

function QueuedColleagueMessage(props: {
  id: string
  text: string
  sender: string
  turn: "ask" | "answer" | "announce"
}) {
  const i18n = useI18n()
  return (
    <BasicToolV2
      data-slot="native-colleague"
      status="pending"
      expandWhilePending
      trigger={{ icon: toolIcon("colleague"), ...incomingColleagueRow(props, i18n.t) }}
    >
      <Markdown text={props.text} cacheKey={`${props.id}:queued-colleague`} />
    </BasicToolV2>
  )
}

function ColleagueMessage(props: { message: SessionMessageColleague }) {
  const i18n = useI18n()
  const actions = useContext(TranscriptActionsContext)
  const agentName = useAgentName()
  const sender = () => agentName(props.message.sender, props.message.names)
  const [draft, setDraft] = createSignal("")
  const [sending, setSending] = createSignal(false)
  const [error, setError] = createSignal("")
  let pendingReply: { text: string; id: string } | undefined
  const send = async () => {
    const text = draft().trim()
    const reply = actions().onReplyColleague
    if (!text || sending() || !reply) return
    if (pendingReply?.text !== text) pendingReply = { text, id: `msg_${crypto.randomUUID().replaceAll("-", "")}` }
    setSending(true)
    setError("")
    try {
      await reply(props.message.id, text, pendingReply.id)
      setDraft("")
      pendingReply = undefined
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : i18n.t("ui.transcript.colleague.replyFailed"))
    } finally {
      setSending(false)
    }
  }
  return (
    <BasicToolV2
      data-slot="native-colleague"
      data-message-id={props.message.id}
      open={actions().onReplyColleague ? true : undefined}
      trigger={{ icon: toolIcon("colleague"), ...incomingColleagueRow({ ...props.message, sender: sender() }, i18n.t) }}
    >
      <Markdown text={props.message.text} cacheKey={`${props.message.id}:colleague`} />
      <Show when={actions().onReplyColleague && props.message.senderSessionID}>
        <form
          class="mt-3 flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          <textarea
            aria-label={i18n.t("ui.transcript.colleague.replyTo", { who: sender() })}
            placeholder={i18n.t("ui.transcript.colleague.replyTo", { who: sender() })}
            class="min-h-20 w-full resize-y rounded-md border border-v2-border-border-base bg-v2-background-bg-base p-2 text-sm"
            value={draft()}
            disabled={sending()}
            onInput={(event) => setDraft(event.currentTarget.value)}
          />
          <Show when={error()}>
            <p role="alert" class="text-sm text-v2-text-text-base">
              {error()}
            </p>
          </Show>
          <button
            type="submit"
            disabled={sending() || !draft().trim()}
            class="self-end rounded-md bg-v2-background-bg-layer-03 px-3 py-1.5 text-sm text-v2-text-text-accent disabled:opacity-50"
          >
            {sending() ? i18n.t("ui.transcript.sending") : i18n.t("ui.transcript.colleague.sendReply")}
          </button>
        </form>
      </Show>
    </BasicToolV2>
  )
}


function UserMessage(props: { message: SessionMessageUser }) {
  const i18n = useI18n()
  const actions = useContext(TranscriptActionsContext)
  const badge = () => SessionOrigin.badge(props.message.origin, (agentID) => actions().agentName?.(agentID))
  const pending = () => isOptimistic(props.message)
  return (
    <div data-slot="native-user" data-message-id={props.message.id} data-pending={pending() ? "" : undefined}>
      <div data-slot="native-user-bubble">
        <Show when={badge()}>
          {(b) => (
            <div data-slot="native-user-origin" data-tone={b().tone}>
              <span data-slot="native-user-origin-label">{b().label}</span>
              <Show when={b().detail}>
                <span data-slot="native-user-origin-detail">{b().detail}</span>
              </Show>
            </div>
          )}
        </Show>
        <Show when={props.message.text.trim()}>
          <Markdown text={props.message.text} cacheKey={props.message.id} />
        </Show>
        <UserAttachments files={props.message.files} agents={props.message.agents} />
        <Reactions
          reactions={props.message.reactions}
          label={(entry) => i18n.t("ui.message.reactedByColleague", { emoji: entry.emoji })}
        />
        <Show when={pending()}>
          <div data-slot="native-user-queued" aria-live="polite">
            <span data-slot="native-user-queued-dot" aria-hidden="true" />
            <span>{i18n.t("ui.transcript.sending")}</span>
          </div>
        </Show>
      </div>
      {/* ⚠️ The row is no longer gated on `onRevert`. The timestamp belongs to EVERY message, and
          hanging it off a host-supplied callback would have made "when did I say this?" answerable
          only in a client that also happens to wire up Revert. */}
      <div data-slot="native-msg-actions">
        <Show when={actions().onRevert && !pending()}>
          <button
            type="button"
            data-slot="native-revert"
            aria-label={i18n.t("ui.transcript.revert.label")}
            title={i18n.t("ui.transcript.revert.title")}
            onClick={() => actions().onRevert?.(props.message.id)}
          >
            {i18n.t("ui.transcript.revert.action")}
          </button>
        </Show>
        <MessageTimestamp created={props.message.time.created} />
      </div>
    </div>
  )
}

function SteerMessage(props: { text: string; cacheKey?: string; files?: SessionMessageUser["files"] }) {
  const i18n = useI18n()
  const toolFold = useContext(ToolFoldContext)
  const key = () => `n:${props.cacheKey ?? props.text.slice(0, 40)}`
  const open = () => toolFold().get(key()) ?? (props.files?.length ?? 0) > 0
  return (
    <BasicToolV2
      data-slot="native-notice"
      data-kind="steer"
      open={open()}
      onOpenChange={(value) => toolFold().set(key(), value)}
      trigger={{ icon: "prompt", title: i18n.t("ui.transcript.steer"), subtitle: firstLine(props.text) }}
    >
      <div data-slot="native-notice-body">
        <Markdown text={props.text} cacheKey={props.cacheKey} />
        <UserAttachments files={props.files} />
      </div>
    </BasicToolV2>
  )
}

const FIRST_LINE_CHARS = 80

function firstLine(text: string): string | undefined {
  const line = text
    .split("\n")
    .map((row) => row.replace(/^[#>*\-\s]+/, "").trim())
    .find((row) => row.length > 0)
  if (line === undefined) return undefined
  return line.length > FIRST_LINE_CHARS ? `${line.slice(0, FIRST_LINE_CHARS - 1)}…` : line
}

function AssistantMessage(props: {
  message: SessionMessageAssistant
  developer?: boolean
  liveTiming?: boolean
  half?: "work" | "answer"
  content?: SessionMessageAssistant["content"]
  chrome?: boolean
  receipt?: boolean
}) {
  const i18n = useI18n()
  const copyableText = () => writtenAnswer(props.message)
  const reasoningParts = createMemo(
    () => props.message.content.filter((c) => c.type === "reasoning" && c.text.trim().length > 0).length,
  )
  const reasoningTokens = () => (reasoningParts() === 1 ? props.message.tokens?.reasoning : undefined)
  const faultText = useFaultText()
  const actions = useContext(TranscriptActionsContext)
  const split = () =>
    answerStart(props.message.content.map((p) => (p.type === "text" ? { ...p, text: readerText(p.text) } : p)))
  const parts = () => {
    if (props.content) return props.content
    if (props.half === "work") return props.message.content.slice(0, split())
    if (props.half === "answer") return props.message.content.slice(split())
    return props.message.content
  }
  const profiledPartID = createMemo(() => firstStepPartID(props.message.content))
  const timingOf = (partID: string) => (profiledPartID() === partID ? props.message.timing : undefined)
  const showReceipt = () => props.receipt ?? props.half !== "answer"
  const showChrome = () => props.chrome ?? props.half !== "work"
  const live = () => !props.message.time.completed && !props.liveTiming
  return (
    <div data-slot="native-assistant" data-message-id={props.message.id}>
      <For each={parts()}>
        {(part) => (
          <Switch>
            <Match when={part.type === "text" && part}>
              {(p) => {
                const written = () => readerText(p().text)
                const shown = () =>
                  actions().shown?.(props.message.id, props.message.content.indexOf(p()), written()) ?? {
                    text: written(),
                    pending: false,
                  }
                return (
                  <Show when={written().trim()}>
                    <div data-slot="native-assistant-text">
                      <Show when={shown().text.trim()}>
                        <Markdown
                          text={shown().text}
                          cacheKey={`${props.message.id}:${p().id}`}
                          streaming={!props.message.time.completed || shown().pending}
                        />
                      </Show>
                      <Show when={shown().pending}>
                        <div data-slot="native-voice-pending" aria-live="polite">
                          <span data-slot="native-voice-pending-dot" aria-hidden="true" />
                          <span>{i18n.t("ui.transcript.recording")}</span>
                        </div>
                      </Show>
                    </div>
                  </Show>
                )
              }}
            </Match>
            <Match when={part.type === "reasoning" && part}>
              {(p) => (
                <Show when={p().text.trim()}>
                  <ReasoningPart
                    part={p()}
                    owner={props.message.id}
                    tokens={reasoningTokens()}
                    timing={timingOf(p().id)}
                    cacheKey={`${props.message.id}:${p().id}`}
                    stats={lastOfKind(props.message.content, p()) ? [{ messageID: props.message.id, channel: "reason" }] : undefined}
                  />
                </Show>
              )}
            </Match>
            <Match when={part.type === "tool" && part}>
              {(p) => (
                <ToolPart
                  part={p()}
                  timing={timingOf(p().id)}
                  developer={props.developer}
                  stats={lastOfKind(props.message.content, p()) ? [{ messageID: props.message.id, channel: "other" }] : undefined}
                />
              )}
            </Match>
          </Switch>
        )}
      </For>
      <Show when={showReceipt() && live()}>
        <div data-slot="native-working" aria-live="polite">
          <span data-slot="native-working-dot" />
          <span>{i18n.t("ui.transcript.working")}</span>
        </div>
      </Show>
      <Show when={showChrome() && props.message.error && sessionErrorDisplay(props.message.error)}>
        {(fault) => (
          <Show
            when={fault().kind !== "interrupted"}
            fallback={
              <div data-slot="native-interrupted-divider">
                <span>{faultText(fault())}</span>
              </div>
            }
          >
            <FaultCard
              messageID={props.message.id}
              error={props.message.error!}
              fault={fault()}
              headline={faultText(fault())}
              actions={actions()}
            />
          </Show>
        )}
      </Show>
      <Show when={showChrome() && props.message.finish === "broken"}>
        <details data-slot="native-broken-reply">
          <summary>{i18n.t("ui.transcript.brokenReply.title")}</summary>
          <div>{i18n.t("ui.transcript.brokenReply.body")}</div>
        </details>
      </Show>
      <Show when={showChrome() && props.message.time.completed && copyableText()}>
        <AnswerActions
          messageID={props.message.id}
          text={copyableText()}
          created={props.message.time.created}
          reactions={props.message.reactions}
          timing={profiledPartID() === undefined ? props.message.timing : undefined}
          stats={[{ messageID: props.message.id, channel: "you" }]}
        />
      </Show>
    </div>
  )
}

function ElapsedTime(props: { startedAt: number; completedAt?: number; live: boolean }) {
  const [now, setNow] = createSignal(Date.now())
  let timer: ReturnType<typeof setInterval> | undefined
  createEffect(() => {
    if (!props.live || props.completedAt !== undefined) {
      if (timer) clearInterval(timer)
      timer = undefined
      return
    }
    if (!timer) timer = setInterval(() => setNow(Date.now()), 250)
  })
  onCleanup(() => {
    if (timer) clearInterval(timer)
  })
  return (
    <Show when={seconds(elapsedMs(props.startedAt, props.completedAt, now()))}>
      {(value) => <span data-slot="native-turn-elapsed">{value()}</span>}
    </Show>
  )
}

function ProfilePhases(props: { timing: TurnTiming; live: boolean; developer?: boolean }) {
  const attempts = () =>
    props.timing.providerAttempts.filter(
      (attempt) => attempt.outcome !== "completed" || props.timing.providerAttempts.length > 1,
    )
  return (
    <ol data-slot="native-turn-phases">
      <For each={props.timing.phases}>
        {(phase) => (
          <li data-current={props.live && phase.completedAt === undefined ? "" : undefined}>
            <div data-slot="native-turn-phase">
              <span>{phaseLabel(phase.phase)}</span>
              <ElapsedTime startedAt={phase.startedAt} completedAt={phase.completedAt} live={props.live} />
            </div>
            <Show when={recallNote(phase.recall) !== undefined}>
              <ul data-slot="native-turn-details">
                <li>{recallNote(phase.recall)}</li>
              </ul>
            </Show>
            <Show when={props.developer && phase.details?.length}>
              <ul data-slot="native-turn-details">
                <For each={phase.details}>
                  {(detail) => (
                    <li>
                      <span>{detailLabel(detail.phase)}</span>
                      <ElapsedTime startedAt={detail.startedAt} completedAt={detail.completedAt} live={props.live} />
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </li>
        )}
      </For>
      <For each={attempts()}>
        {(attempt) => (
          <li data-kind={attempt.outcome === "retry" ? "retry" : "attempt"}>
            <div data-slot="native-turn-phase">
              <span>{attemptLabel(attempt)}</span>
              <ElapsedTime startedAt={attempt.dispatchedAt} completedAt={attempt.completedAt} live={props.live} />
            </div>
          </li>
        )}
      </For>
    </ol>
  )
}

function StepProfile(props: { timing?: TurnTiming; live?: boolean; developer?: boolean }) {
  const i18n = useI18n()
  const [open, setOpen] = createSignal(false)
  return (
    <Show when={props.timing}>
      {(timing) => (
        <KobaltePopover placement="bottom-start" gutter={6} modal={false} open={open()} onOpenChange={setOpen}>
          <KobaltePopover.Trigger
            as="span"
            data-slot="native-step-profile"
            data-open={open() ? "" : undefined}
            aria-label={i18n.t("ui.transcript.profiling")}
            title={i18n.t("ui.transcript.profiling")}
            onClick={(event: MouseEvent) => event.stopPropagation()}
            onPointerDown={(event: PointerEvent) => event.stopPropagation()}
            onKeyDown={(event: KeyboardEvent) => event.stopPropagation()}
          >
            <span aria-hidden="true">⏱</span>
          </KobaltePopover.Trigger>
          <KobaltePopover.Portal>
            <KobaltePopover.Content data-component="native-step-profile-popup" onClick={(event: MouseEvent) => event.stopPropagation()}>
              <div data-slot="native-step-profile-head">
                <span>{i18n.t("ui.transcript.profiling")}</span>
                <ElapsedTime startedAt={timing().startedAt} completedAt={timing().completedAt} live={props.live === true} />
              </div>
              <ProfilePhases timing={timing()} live={props.live === true} developer={props.developer} />
            </KobaltePopover.Content>
          </KobaltePopover.Portal>
        </KobaltePopover>
      )}
    </Show>
  )
}

function ItemStats(props: { keys: readonly StatsKey[] }) {
  const i18n = useI18n()
  const index = useContext(ItemStatsContext)
  const measured = createMemo(() => {
    const current = index()
    return current === undefined || props.keys.length === 0 ? undefined : combined(current, props.keys)
  })
  const [open, setOpen] = createSignal(false)
  let openAtPress = false
  const stop = (event: Event) => event.stopPropagation()
  return (
    <Show when={measured()}>
      {(stats) => {
        const genes = () => stats().genes
        const shownGenes = () => genes()?.slice(0, GENES_SHOWN) ?? []
        const share = (weight: number) => `${Math.round((weight / Math.max(1, stats().tokens)) * 100)}%`
        return (
          <KobaltePopover placement="bottom-start" gutter={6} modal={false} open={open()} onOpenChange={setOpen}>
            <KobaltePopover.Anchor
              as="span"
              role="button"
              tabIndex={0}
              data-slot="native-item-stats"
              data-open={open() ? "" : undefined}
              aria-label={i18n.t("ui.transcript.stats")}
              aria-expanded={open()}
              title={i18n.t("ui.transcript.stats")}
              onPointerDown={(event: PointerEvent) => {
                event.stopPropagation()
                openAtPress = open()
              }}
              onClick={(event: MouseEvent) => {
                event.preventDefault()
                event.stopPropagation()
                setOpen(!openAtPress)
              }}
              onKeyDown={(event: KeyboardEvent) => {
                event.stopPropagation()
                if (event.key !== "Enter" && event.key !== " ") return
                event.preventDefault()
                setOpen(!open())
              }}
            >
              <svg aria-hidden="true" viewBox="0 0 12 12" width="11" height="11" fill="currentColor">
                <rect x="1.5" y="6" width="2" height="4.5" rx="0.5" />
                <rect x="5" y="2" width="2" height="8.5" rx="0.5" />
                <rect x="8.5" y="4.5" width="2" height="6" rx="0.5" />
              </svg>
            </KobaltePopover.Anchor>
            <KobaltePopover.Portal>
              <KobaltePopover.Content data-component="native-item-stats-popup" onClick={stop}>
                <div data-slot="native-step-profile-head">
                  <span>{i18n.t("ui.transcript.stats")}</span>
                  <span>{i18n.t("ui.transcript.stats.tokens", { count: stats().tokens })}</span>
                </div>
                <div data-slot="native-item-stats-row" title={i18n.t("ui.transcript.stats.perplexity.hint")}>
                  <span>{i18n.t("ui.transcript.stats.perplexity")}</span>
                  <strong>{stats().perplexity.toFixed(2)}</strong>
                </div>
                <Show when={genes()}>
                  {(list) => (
                    <>
                      <div data-slot="native-item-stats-section" title={i18n.t("ui.transcript.stats.genes.hint")}>
                        {i18n.t("ui.transcript.stats.genes")}
                      </div>
                      <Show
                        when={list().length > 0}
                        fallback={<div data-slot="native-item-stats-empty">{i18n.t("ui.transcript.stats.genes.none")}</div>}
                      >
                        <ul data-slot="native-item-stats-genes">
                          <For each={shownGenes()}>
                            {([gene, weight]) => (
                              <li data-base={gene === BASE_GENE ? "" : undefined}>
                                <span data-slot="native-item-stats-gene">
                                  {gene === BASE_GENE ? i18n.t("ui.transcript.stats.base") : gene}
                                </span>
                                <span data-slot="native-item-stats-weight">
                                  {weight.toFixed(1)} · {share(weight)}
                                </span>
                              </li>
                            )}
                          </For>
                        </ul>
                        <Show when={list().length > GENES_SHOWN}>
                          <div data-slot="native-item-stats-empty">
                            {i18n.t("ui.transcript.stats.more", { count: list().length - GENES_SHOWN })}
                          </div>
                        </Show>
                      </Show>
                    </>
                  )}
                </Show>
              </KobaltePopover.Content>
            </KobaltePopover.Portal>
          </KobaltePopover>
        )
      }}
    </Show>
  )
}

const GENES_SHOWN = 12

function LiveWorking(props: { timing: TurnTiming; developer?: boolean; runStartedAt?: number; tokens?: string }) {
  const i18n = useI18n()
  const messages = useContext(TranscriptMessagesContext)
  const [tick, setTick] = createSignal(Date.now())
  createEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })
  const note = () => {
    const phase = currentPhase(props.timing)
    return phase
      ? longStageNote(phase.phase, elapsedMs(phase.startedAt, phase.completedAt, tick()), {
          imageAttachments: imageAttachmentsForCurrentRun(messages()),
        })
      : undefined
  }
  return (
    <>
      <div data-slot="native-working" data-live="" aria-live="polite">
        <span data-slot="native-working-dot" aria-hidden="true" />
        <span>{i18n.t("ui.transcript.working")}</span>
        <Show when={props.tokens}>{(count) => <span data-slot="native-turn-tokens">{count()}</span>}</Show>
        <ElapsedTime startedAt={props.runStartedAt ?? props.timing.startedAt} completedAt={props.timing.completedAt} live />
        <StepProfile timing={props.timing} live developer={props.developer} />
      </div>
      <Show when={note()}>
        {(text) => (
          <div data-slot="native-turn-note" role="status">
            {text()}
          </div>
        )}
      </Show>
    </>
  )
}

function FaultCard(props: {
  messageID: string
  error: NonNullable<SessionMessageAssistant["error"]>
  fault: SessionErrorDisplay
  headline: string
  actions: TranscriptActions
}) {
  const i18n = useI18n()
  const [retrying, setRetrying] = createSignal(false)
  const labels = () => ({
    retry: i18n.t("ui.transcript.error.retry"),
    chooseModel: i18n.t("ui.transcript.error.chooseModel"),
    technicalDetails: i18n.t("ui.transcript.error.technicalDetails"),
    copyDetails: i18n.t("ui.transcript.error.copyDetails"),
    working: i18n.t("ui.transcript.working"),
  })
  const diagnostic = () => sessionErrorDiagnostic(props.error)
  const retry = async () => {
    if (retrying() || !props.actions.onRetry) return
    setRetrying(true)
    await Promise.resolve(props.actions.onRetry(props.messageID))
      .catch(() => undefined)
      .finally(() => setRetrying(false))
  }
  return (
    <div data-slot="native-error" role="alert">
      <div data-slot="native-error-headline">{props.headline}</div>
      <Show when={props.fault.detail}>{(detail) => <div data-slot="native-error-detail">{detail()}</div>}</Show>
      <details data-slot="native-error-details">
        <summary>{labels().technicalDetails}</summary>
        <pre>{diagnostic()}</pre>
      </details>
      <div data-slot="native-error-actions">
        <Show when={props.fault.canRetry && props.actions.onRetry}>
          <button type="button" disabled={retrying()} onClick={() => void retry()}>
            {labels().retry}
          </button>
        </Show>
        <Show when={props.actions.onChooseModel}>
          <button type="button" onClick={() => props.actions.onChooseModel?.()}>
            {labels().chooseModel}
          </button>
        </Show>
        <button type="button" onClick={() => void navigator.clipboard?.writeText(diagnostic())}>
          {labels().copyDetails}
        </button>
      </div>
    </div>
  )
}

export const reasoningFoldKey = (owner: string, partID: string): string => `r:${owner}:${partID}`

export const RECEIPT_LIVE_KEY = "receipt:live"

export const receiptFoldKey = (messageID: string | undefined): string => `receipt:${messageID ?? "live"}`

function VisceralRecordRow(props: { part: SessionMessageAssistantReasoning; owner: string; timing?: TurnTiming }) {
  const toolFold = useContext(ToolFoldContext)
  const stepName = useStepName()
  const record = () => visceralRecord(readerText(props.part.text))
  const key = () => reasoningFoldKey(props.owner, props.part.id)
  return (
    <Show when={record()}>
      {(found) => (
        <BasicToolV2
          data-slot="native-visceral"
          data-visceral={found().name}
          status="completed"
          open={toolFold().get(key()) ?? false}
          onOpenChange={(value) => toolFold().set(key(), value)}
          trigger={{
            icon: toolIcon(found().name),
            title: stepName(found().name),
            subtitle: found().detail,
            action: <StepProfile timing={props.timing} />,
          }}
        >
          <div data-slot="native-visceral-outcome">{found().outcome}</div>
        </BasicToolV2>
      )}
    </Show>
  )
}

function ReasoningPart(props: {
  part: SessionMessageAssistantReasoning
  owner: string
  tokens?: number
  timing?: TurnTiming
  cacheKey?: string
  stats?: readonly StatsKey[]
}) {
  if (isVisceralPart(props.part.id)) return <VisceralRecordRow part={props.part} owner={props.owner} timing={props.timing} />
  if (props.part.id.startsWith(FELT_PART_PREFIX))
    return <FeltMessage id={props.part.id} text={props.part.text.replace(/^\*|\*$/g, "")} timing={props.timing} />
  const i18n = useI18n()
  const foldMode = useContext(ReasoningFoldContext)
  const toolFold = useContext(ToolFoldContext)
  const key = () => reasoningFoldKey(props.owner, props.part.id)
  const completed = () => !!props.part.time?.completed
  const open = () =>
    toolFold().get(key()) ?? foldOpenDefault(foldMode().reasoning)
  const tokenLabel = () => reasoningTokenLabel(props.tokens, props.part.text)
  return (
    <BasicToolV2
      data-slot="native-reasoning"
      data-streaming={completed() ? undefined : ""}
      status={completed() ? "completed" : "running"}
      expandWhilePending
      open={open()}
      onOpenChange={(value) => toolFold().set(key(), value)}
      trigger={{
        icon: "brain",
        title: i18n.t(completed() ? "ui.transcript.step.reason" : "ui.transcript.reasoning.live"),
        subtitle: tokenLabel(),
        action: (
          <>
            <ItemStats keys={props.stats ?? []} />
            <StepProfile timing={props.timing} />
          </>
        ),
      }}
    >
      <div data-slot="native-reasoning-body">
        <Markdown text={readerText(props.part.text).replaceAll("~", "\\~")} cacheKey={props.cacheKey} />
      </div>
    </BasicToolV2>
  )
}



function ToolPart(props: {
  part: SessionMessageAssistantTool
  timing?: TurnTiming
  developer?: boolean
  stats?: readonly StatsKey[]
}) {
  const i18n = useI18n()
  const messages = useContext(TranscriptMessagesContext)
  const toolContext = useContext(ToolContext)
  const meta = () => toolMeta(props.part, i18n, messages())
  const foldMode = useContext(ReasoningFoldContext)
  const toolFold = useContext(ToolFoldContext)
  const cardDefault = () => (props.part.name === "todowrite" ? false : foldOpenDefault(foldMode().tool))
  const cardOpen = createMemo(() => toolFold().get(`t:${props.part.id}`) ?? cardDefault())
  const setCardOpen = (value: boolean) => toolFold().set(`t:${props.part.id}`, value)
  const faultText = useFaultText()
  const actions = useContext(TranscriptActionsContext)
  const [now, setNow] = createSignal(Date.now())
  const input = () => toolInput(props.part.state)
  const timed = () => props.part.name === "bash" || props.part.name === "wait"
  createEffect(() => {
    if (!toolContext().commandTiming || !timed() || props.part.state.status !== "running") return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    onCleanup(() => clearInterval(timer))
  })
  const shellCommand = () => (props.part.name === "bash" ? str(input().command) : undefined)
  const bashTitle = () =>
    str(input().title)?.trim() || props.part.title || shellActionTitle(shellCommand() ?? "")
  const elapsed = () =>
    toolContext().commandTiming && timed() && props.part.state.status !== "pending"
      ? commandElapsed(
          props.part.time.ran ?? props.part.time.created,
          props.part.time.completed,
          now(),
          toolTimeoutMs(props.part.name, input(), toolContext().maxTimeoutMs),
        )
      : undefined
  const profile = () => (
    <>
      <ItemStats keys={props.stats ?? []} />
      <StepProfile timing={props.timing} developer={props.developer} />
    </>
  )
  return (
    <Switch>
      <Match when={props.part.name === "todowrite"}>
        <TodoTool
          part={props.part}
          action={profile()}
          active={toolContext().active?.toolID === props.part.id}
          open={cardOpen()}
          onOpenChange={setCardOpen}
        />
      </Match>

      <Match when={props.part.state.status === "error" && props.part.state}>
        {(state) => (
          <ToolErrorCardV2
            data-slot="native-tool"
            title={
              <>
                {props.part.name === "bash" ? bashTitle() : meta().title}
                <span data-slot="native-tool-failed">{i18n.t("ui.toolErrorCard.failed")}</span>
                {profile()}
              </>
            }
            subtitle={faultText(sessionErrorDisplay(state().error))}
            suffix={<ToolBody part={props.part} />}
          />
        )}
      </Match>
      <Match when={true}>
        <BasicToolV2
          data-slot="native-tool"
          status={props.part.state.status}
          open={cardOpen()}
          onOpenChange={setCardOpen}
          expandWhilePending={props.part.name === "bash" || toolContext().active?.toolID === props.part.id}
          trigger={{
            icon: toolIcon(props.part.name),
            title: props.part.name === "bash" ? bashTitle() : meta().title,
            subtitle: props.part.name === "bash" ? undefined : meta().subtitle,
            timing: elapsed(),
            args: meta().args,
            action: profile(),
          }}
        >
          <ToolBody part={props.part} />
          <Show when={props.part.name === "bash" && props.part.state.status === "running" && actions().onStopCommand}>
            <CommandStop onStop={(reason) => actions().onStopCommand?.(props.part.id, reason)} />
          </Show>
        </BasicToolV2>
      </Match>
    </Switch>
  )
}

function CommandStop(props: { onStop: (reason: string) => void | Promise<void> }) {
  const i18n = useI18n()
  const [reason, setReason] = createSignal("")
  const [stopping, setStopping] = createSignal(false)
  const stop = async () => {
    const why = reason().trim()
    if (!why || stopping()) return
    setStopping(true)
    try {
      await props.onStop(why)
    } finally {
      setStopping(false)
    }
  }
  return (
    <div data-slot="native-command-stop">
      <input
        value={reason()}
        placeholder={i18n.t("ui.transcript.command.stopReason")}
        aria-label={i18n.t("ui.transcript.command.stopReason")}
        onInput={(event) => setReason(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void stop()
        }}
      />
      <button type="button" disabled={!reason().trim() || stopping()} onClick={() => void stop()}>
        {stopping() ? i18n.t("ui.transcript.command.stopping") : i18n.t("ui.transcript.command.stop")}
      </button>
    </div>
  )
}

function TodoTool(props: {
  part: SessionMessageAssistantTool
  action?: JSX.Element
  active?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const i18n = useI18n()
  const todos = () => {
    const raw = toolInput(props.part.state).todos ?? structuredTodos(props.part.state)
    return Array.isArray(raw) ? (raw as Array<{ content?: string; status?: string }>) : []
  }
  const done = () => todos().filter((t) => t.status === "completed").length
  return (
    <BasicToolV2
      data-slot="native-tool"
      status={props.part.state.status}
      open={props.open}
      onOpenChange={props.onOpenChange}
      expandWhilePending={props.active}
      trigger={{
        icon: toolIcon(props.part.name),
        title: i18n.t("ui.transcript.todos"),
        subtitle: todos().length ? `${done()}/${todos().length}` : undefined,
        action: props.action,
      }}
    >
      <ul data-slot="native-todos">
        <For each={todos()}>
          {(todo) => (
            <li data-slot="native-todo" data-status={todo.status ?? "pending"}>
              <span data-slot="native-todo-mark" aria-hidden="true">
                {todo.status === "completed" ? "✓" : todo.status === "in_progress" ? "◐" : "○"}
              </span>
              <span data-slot="native-todo-content">{todo.content}</span>
            </li>
          )}
        </For>
      </ul>
    </BasicToolV2>
  )
}

function ToolBody(props: { part: SessionMessageAssistantTool }) {
  const directory = useContext(TranscriptDirectoryContext)
  const output = () => {
    const state = props.part.state
    if (state.status === "completed" || state.status === "running" || state.status === "error")
      return toolContentText(state.content)
    return ""
  }
  const paths = () => {
    const state = props.part.state
    const settled = state.status === "completed" || state.status === "error"
    return fileMutationDisplayPaths({
      name: props.part.name,
      args: toolInput(state),
      directory: directory(),
      result: settled ? state.result : undefined,
      structured: state.status === "pending" ? undefined : state.structured,
    })
  }
  return (
    <div data-slot="native-tool-io">
      <For each={paths()}>{(path) => <pre data-slot="native-tool-path">{path}</pre>}</For>
      <Show
        when={filePatches(props.part.state)}
        fallback={
          <>
            <pre data-slot="native-tool-input">{toolInputText(props.part.state)}</pre>
            <Show when={output()}>
              <pre data-slot="native-tool-output">{output()}</pre>
            </Show>
          </>
        }
      >
        {(patches) => <For each={patches()}>{(patch) => <DiffView patch={patch} />}</For>}
      </Show>
    </div>
  )
}

function DiffView(props: { patch: string }) {
  const lines = () => props.patch.split("\n")
  return (
    <pre data-slot="native-tool-diff">
      <For each={lines()}>{(line) => <div data-diff-line={diffLineKind(line)}>{line.length ? line : " "}</div>}</For>
    </pre>
  )
}


function ShellMessage(props: { message: SessionMessageShell }) {
  return (
    <div data-slot="native-shell" data-message-id={props.message.id}>
      <div data-slot="native-shell-command">$ {props.message.command}</div>
      <Show when={props.message.output.trim()}>
        <pre data-slot="native-shell-output">{props.message.output}</pre>
      </Show>
    </div>
  )
}

function NoticeMessage(props: {
  kind: "system" | "synthetic"
  text: string
  messageID?: string
  sessionID?: string
  repair?: SessionMessageSynthetic["repair"]
}) {
  const i18n = useI18n()
  const actions = useContext(TranscriptActionsContext)
  const [repairState, setRepairState] = createSignal<"idle" | "pending" | "done">("idle")
  const unpinDevice = async () => {
    const handler = actions().onUnpinDevice
    if (!handler || !props.sessionID || repairState() === "pending") return
    setRepairState("pending")
    try {
      await handler(props.sessionID)
      setRepairState("done")
    } catch {
      setRepairState("idle")
    }
  }
  if (props.kind === "synthetic")
    return (
      <div
        data-slot="native-notice-visible"
        data-kind="synthetic"
        role="status"
        style={{
          margin: "0.5rem 0",
          padding: "0.625rem 0.875rem",
          "border-radius": "8px",
          border: "1px solid var(--v2-border-border-muted)",
          background: "var(--v2-background-bg-layer-01)",
          color: "var(--v2-text-text-base)",
          "font-size": "0.85rem",
        }}
      >
        <Markdown text={props.text} cacheKey={props.messageID} />
        <Show when={props.repair?.type === "unpin-device" && actions().onUnpinDevice}>
          <button
            type="button"
            data-slot="native-notice-repair"
            disabled={repairState() !== "idle"}
            onClick={() => void unpinDevice()}
            style={{
              margin: "0.5rem 0 0",
              padding: "0.375rem 0.625rem",
              "border-radius": "6px",
              border: "1px solid var(--v2-border-border-muted)",
              background: "var(--v2-background-bg-layer-02)",
              color: "var(--v2-text-text-base)",
              cursor: repairState() === "idle" ? "pointer" : "default",
            }}
          >
            {repairState() === "done"
              ? i18n.t("ui.transcript.device.unpinned")
              : repairState() === "pending"
                ? i18n.t("ui.transcript.device.unpinning")
                : i18n.t("ui.transcript.device.unpin")}
          </button>
        </Show>
      </div>
    )
  return (
    <BasicToolV2
      data-slot="native-notice"
      data-kind="system"
      trigger={{ icon: "info", title: i18n.t("ui.transcript.context"), subtitle: firstLine(props.text) }}
    >
      <div data-slot="native-notice-body">
        <Markdown text={props.text} cacheKey={props.messageID} />
      </div>
    </BasicToolV2>
  )
}

function CompactionMessage(props: { message: SessionMessageCompaction | SessionMessageCompactionStatus }) {
  const i18n = useI18n()
  const [now, setNow] = createSignal(Date.now())
  const pending = () => props.message.type === "compaction-status" && props.message.status !== "failed"
  createEffect(() => {
    if (!pending()) return
    const timer = setInterval(() => setNow(Date.now()), 250)
    onCleanup(() => clearInterval(timer))
  })
  const elapsed = () => seconds(elapsedMs(props.message.time.created, props.message.time.completed, now()))
  const status = () => (props.message.type === "compaction-status" ? props.message.status : undefined)
  const summary = () => (props.message.type === "compaction" ? SummaryText.unwrap(props.message.summary) : "")
  const label = () => {
    const phase = status()
    if (phase !== undefined && phase !== "failed") {
      const tokens = Token.estimateFromChars(props.message.generatedChars ?? 0)
      const time = elapsed() ?? "0:00"
      if (tokens > 0) return i18n.t("ui.transcript.compacting", { tokens, time })
      return phase === "queued"
        ? i18n.t("ui.transcript.compacting.queued", { time })
        : i18n.t("ui.transcript.compacting.reading", { time })
    }
    if (props.message.type === "compaction-status")
      return elapsed()
        ? i18n.t("ui.transcript.compaction.failed", { time: elapsed()! })
        : i18n.t("ui.transcript.compaction.failed.short")
    if (summary() === "")
      return i18n.t("ui.transcript.compacted.unsummarized", { time: elapsed() ?? "0:00" })
    return elapsed() ? i18n.t("ui.transcript.compacted.in", { time: elapsed()! }) : i18n.t("ui.transcript.compacted")
  }
  return (
    <BasicToolV2
      data-slot="native-compaction"
      status={pending() ? "running" : props.message.type === "compaction-status" ? "error" : "completed"}
      aria-live={pending() ? "polite" : undefined}
      trigger={{
        icon: toolIcon(COMPACTION_STEP),
        title: i18n.t("ui.transcript.step.compaction"),
        subtitle: label(),
      }}
    >
      <Show when={summary()}>
        <div data-slot="native-notice-body">
          <Markdown text={summary()} cacheKey={`${props.message.id}:summary`} />
        </div>
      </Show>
    </BasicToolV2>
  )
}


interface ToolMeta {
  title: string
  subtitle?: string
  args?: string[]
}

function toolMeta(part: SessionMessageAssistantTool, i18n: UiI18n, messages: readonly SessionMessage[]): ToolMeta {
  const meta = finishedToolMeta(part, i18n, messages)
  if (part.state.status !== "pending" && part.state.status !== "running") return meta
  const ongoing = ONGOING_TITLES[part.name]
  const title = ongoing === undefined ? meta.title : i18n.t(ongoing)
  if (part.state.status === "running") return { ...meta, title }
  return { ...meta, title, subtitle: meta.subtitle ?? i18n.t("ui.transcript.tool.composing") }
}

const ONGOING_TITLES: Readonly<Record<string, Parameters<UiI18n["t"]>[0]>> = {
  write: "ui.transcript.tool.write.ongoing",
  edit: "ui.transcript.tool.edit.ongoing",
  apply_patch: "ui.transcript.tool.patch.ongoing",
}

function finishedToolMeta(part: SessionMessageAssistantTool, i18n: UiI18n, messages: readonly SessionMessage[]): ToolMeta {
  const input = toolInput(part.state)
  switch (part.name) {
    case "read": {
      const args: string[] = []
      const offset = num(input.offset)
      const limit = num(input.limit)
      if (offset !== undefined) args.push(i18n.t("ui.transcript.tool.read.offset", { value: offset }))
      if (limit !== undefined) args.push(i18n.t("ui.transcript.tool.read.limit", { value: limit }))
      return { title: i18n.t("ui.transcript.tool.read"), subtitle: filePathOf(input), args }
    }
    case "list":
      return { title: i18n.t("ui.transcript.tool.list"), subtitle: basename(input.path) ?? str(input.path) }
    case "glob":
      return { title: i18n.t("ui.transcript.tool.glob"), subtitle: str(input.pattern) }
    case "grep":
      return { title: i18n.t("ui.transcript.tool.grep"), subtitle: str(input.pattern) }
    case "webfetch":
      return { title: i18n.t("ui.transcript.tool.webfetch"), subtitle: str(input.url) }
    case "websearch":
      return { title: i18n.t("ui.transcript.tool.websearch"), subtitle: str(input.query) }
    case "js":
      return { title: i18n.t("ui.transcript.tool.js") }
    case "task":
      return {
        title: str(input.subagent_type) ? cap(str(input.subagent_type)!) : i18n.t("ui.transcript.tool.task"),
        subtitle: part.title?.trim() || str(input.description),
      }
    case "bash":
      return { title: i18n.t("ui.transcript.tool.bash"), subtitle: str(input.command) }
    case "edit":
      return { title: i18n.t("ui.transcript.tool.edit"), subtitle: filePathOf(input) }
    case "write":
      return { title: i18n.t("ui.transcript.tool.write"), subtitle: filePathOf(input) }
    case "apply_patch": {
      const files = Array.isArray(input.files) ? input.files.length : undefined
      return {
        title: i18n.t("ui.transcript.tool.patch"),
        subtitle: files ? i18n.plural("ui.transcript.tool.patch.files", files) : undefined,
      }
    }
    case "colleague":
      return colleagueRow(input, i18n.t)
    default:
      return { title: part.name }
  }
}

function toolInput(state: SessionMessageAssistantTool["state"]): Record<string, unknown> {
  return toolInputForDisplay(state)
}

function structuredFiles(
  state: SessionMessageAssistantTool["state"],
): Array<{ patch?: string; additions?: number; deletions?: number }> | undefined {
  if (state.status !== "completed" && state.status !== "error") return undefined
  const files = (state.structured as { files?: unknown }).files
  return Array.isArray(files) ? (files as Array<{ patch?: string; additions?: number; deletions?: number }>) : undefined
}

function filePatches(state: SessionMessageAssistantTool["state"]): string[] | undefined {
  const patches = structuredFiles(state)
    ?.map((f) => f.patch)
    .filter((p): p is string => typeof p === "string" && p.length > 0)
  return patches && patches.length ? patches : undefined
}

function structuredTodos(state: SessionMessageAssistantTool["state"]): unknown {
  return state.status === "pending" ? undefined : (state.structured as { todos?: unknown }).todos
}

function diffLineKind(line: string): "meta" | "hunk" | "add" | "del" | "ctx" {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("Index:") || line.startsWith("===="))
    return "meta"
  if (line.startsWith("@@")) return "hunk"
  if (line.startsWith("+")) return "add"
  if (line.startsWith("-")) return "del"
  return "ctx"
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length ? v : undefined
}

function num(v: unknown): number | undefined {
  return typeof v === "number" ? v : undefined
}

function filePathOf(input: Record<string, unknown>): string | undefined {
  return basename(input.path) ?? basename(input.filePath)
}

function basename(p: unknown): string | undefined {
  const s = str(p)
  if (!s) return undefined
  const parts = s.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? s
}

function cap(s: string): string {
  return s.length ? s[0]!.toUpperCase() + s.slice(1) : s
}

function toolContentText(content: readonly LlmToolContent[]): string {
  return content
    .map((item) => (item.type === "text" ? item.text : `[file: ${item.name ?? item.uri}]`))
    .join("\n")
    .trim()
}

function toolInputText(state: SessionMessageAssistantTool["state"]): string {
  if (state.status === "pending") return state.input
  try {
    return JSON.stringify(state.input, null, 2)
  } catch {
    return String(state.input)
  }
}
