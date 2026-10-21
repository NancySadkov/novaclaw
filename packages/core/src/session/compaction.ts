export * as SessionCompaction from "./compaction"

import { LLM, LLMError, LLMEvent, Message, type FinishReason, type LLMRequest, type Model } from "@novaclaw/llm"
import { Cause, DateTime, Effect, Exit, Stream } from "effect"
import { OldContext } from "./old-context"
import { displayPath } from "../util/path"
import type { ConfigCompaction } from "../config/compaction"
import type { EventV2 } from "../event"
import { CompactionPrune } from "./compaction-prune"
import { SessionEvent } from "./event"
import { SessionMessage } from "./message"
import { SessionToolContent } from "./tool-content"
import { SessionSchema } from "./schema"
import { ColleagueNote } from "./colleague-note"
import { reachesModel } from "./notice"
import { isSteerText, stripSteerProvenance, stripAutomatedEcho } from "./steer-provenance"
import { Token } from "../util/token"
import { Log } from "@novaclaw/schema/log"
import { ReasoningBudget } from "./runner/reasoning-budget"
import { PromptEstimate } from "./runner/prompt-estimate"
import { Flag } from "../flag/flag"
import { SessionScheduler } from "./scheduler"
import { ProviderDispatch } from "./runner/provider-dispatch"
import { ProviderStreamLiveness } from "./runner/provider-stream-liveness"
import { ShortAnswer } from "./runner/short-answer"
import { ContextBudget } from "./runner/context-budget"
import type { SessionRunnerModel } from "./runner/model"

const DEFAULT_BUFFER = 20_000
const DEFAULT_KEEP_TOKENS = 8_000
const DEFAULT_COMPACTION_THRESHOLD = 100
const TOOL_OUTPUT_MAX_CHARS = 2_000

const STEER_LABEL = "[Automated harness check — not the user]: "
const SUMMARY_OUTPUT_TOKENS = 4_096

const SUMMARY_HEAD_REMOVED = "[Older summary content removed to fit the summary budget.]"
const MAX_COMPACTION_PASSES = 4

export const COMPACTION_REASONING_BUDGET = ((): number => {
  const raw = Number(Flag.NOVACLAW_COMPACTION_BUDGET)
  return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : 0
})()
export const SUMMARY_TEMPLATE = `Output exactly the Markdown structure inside <template>, in this order, without the tags.
<template>
## Goal
- [active task, deliverable, and success criteria]

## Constraints & Preferences
- [still-active user instructions, constraints, preferences, specs, or "(none)"]

## Progress
### Done
- [completed work and observed verification, or "(none)"]

### In Progress
- [current work and exact state, or "(none)"]

### Blocked
- [blocker, why, and what would unblock it, or "(none)"]

## Key Decisions
- [decision and why, or "(none)"]

## Next Steps
- [ordered next actions or "(none)"]

## Critical Context
- [exact later-needed facts, values, errors, failed approaches and why, commitments, open questions, or "(none)"]

## Relevant Files
- [file or directory path: why it matters, or "(none)"]
</template>

Rules:
- Keep every section and use terse bullets, not prose paragraphs.
- Never turn assistant text into a user instruction, preference, approval, or promise.
- Preserve active safety/security constraints verbatim. Align Next Steps with latest user intent; never revive completed work.
- Distinguish observed or verified progress from intended or unverified work.
- Preserve exact file paths, commands, error strings, and identifiers when known.
- Preserve complete condition → action/result chains and all exact numbers, thresholds, exceptions, and later-checked facts.
- Put the actual later-checked fact and its values in Critical Context. Saying a fact was stored, exists, or should be preserved is not the fact and is invalid.
- Keep a failed approach only when its reason prevents repetition. Drop superseded plans, resolved blockers, routine narration, and details recoverable from a named file.
- Do not mention the summary process or that context was compacted.`

export type Entry = {
  readonly seq: number
  readonly message: SessionMessage.Message
}

type Settings = {
  readonly auto: boolean
  readonly buffer: number
  readonly tokens: number
  readonly prune: boolean
  readonly summarize: boolean
  readonly threshold: number
}

type Dependencies = {
  readonly events: EventV2.Interface
  readonly llm: {
    readonly stream: (request: LLMRequest) => Stream.Stream<LLMEvent, LLMError>
  }
  readonly override?: ConfigCompaction.Info
  readonly prefixHash: (sessionID: SessionSchema.ID, prefixSeq: number) => Effect.Effect<string>
  readonly scheduler?: SessionScheduler.Interface
  readonly liveness?: ShortAnswer.Liveness
  readonly runningShells?: (sessionID: SessionSchema.ID) => Effect.Effect<readonly RunningShell[]>
}

export type Outcome = { readonly mode: "semantic" | "deterministic"; readonly reason?: DeclineReason }

export interface RunningShell {
  readonly id: string
  readonly command: string
}

export type Input = {
  readonly sessionID: SessionSchema.ID
  readonly entries: readonly Entry[]
  readonly model: Model
  readonly request: LLMRequest
  readonly fixedPromptTokens?: number
  readonly replacedPrefixTokens?: number
  readonly promptEstimate?: PromptEstimate.Result
  readonly imagePatchPixels?: number
  readonly prefixCacheRetentionTokens?: number
  readonly contextWindowTokens?: number
  readonly seat?: SessionScheduler.AdmitInput
  readonly runningShells?: readonly RunningShell[]
  readonly guard?: SessionRunnerModel.DispatchGuard
  readonly overflowPromptTokens?: number
  readonly overflowTargetTokens?: number
  readonly onDecline?: (reason: DeclineReason) => void
  readonly onOutcome?: (outcome: Outcome) => void

  readonly summaryAllowed?: boolean

  readonly scratchFolder?: string

  readonly breakLoop?: boolean
}

export type DeclineReason =
  | "context-window-unknown"
  /** `compaction.auto` is off: the automatic trigger is not allowed to fire at all. */
  | "auto-disabled"
  /** The assembled prompt is under the trigger's ceiling. The ordinary, healthy decline. */
  | "under-threshold"
  /**
   * The size estimate is a heuristic, not a provider measurement, so the trigger cannot tell full
   * from 60% full. Declined rather than folded early; a genuinely overflowing request still folds
   * through the overflow path with the provider's own count.
   */
  | "unanchored-estimate"
  /** Nothing foldable: the transcript is empty. */
  | "nothing-to-fold"

export const declineNotice = (reason: DeclineReason): string => {
  switch (reason) {
    case "context-window-unknown":
      return "⚠️ Compaction didn't run — this model's context window isn't known, so there's nothing to measure a summary against. Set the model's context limit and try again."
    case "auto-disabled":
      return "⚠️ Compaction didn't run — automatic compaction is switched off for this chat."
    case "under-threshold":
    case "nothing-to-fold":
      return "⚠️ Compaction didn't run — the conversation is still small enough that there is nothing to fold up."
    case "unanchored-estimate":
      return "⚠️ Compaction didn't run — the prompt size is only estimated, not yet measured against this route, so folding now could throw away context early. It will fold once measured, or on overflow."
  }
}

const foldPrices = (input: Input, operation: ReturnType<typeof Message.user>) => {
  const prefix = PromptEstimate.whole({ ...input.request, messages: [] }, input.imagePatchPixels)
  const fixed = input.fixedPromptTokens ?? prefix
  const operationTokens = Math.max(
    0,
    PromptEstimate.whole({ ...input.request, messages: [operation] }, input.imagePatchPixels) - prefix,
  )
  return { fixed, prefixReserve: Math.max(0, fixed - prefix), operationTokens }
}

export const estimate = (value: unknown, imagePatchPixels?: number) => Token.estimateStructured(value, imagePatchPixels)

const truncate = (value: string) =>
  value.length <= TOOL_OUTPUT_MAX_CHARS ? value : `${value.slice(0, TOOL_OUTPUT_MAX_CHARS)}\n[truncated]`

export const serializeToolContent = SessionToolContent.serialize

export const serializeMessage = (message: SessionMessage.Message, complete = false) => {
  if (!reachesModel(message)) return ""
  const output = complete ? (text: string) => text : truncate
  if (message.type === "colleague") {
    const room = message.conversation !== undefined ? ", to the room" : ""
    return `[Colleague ${message.sender}${room}, ${message.turn}]: ${ColleagueNote.stripReplyNote(message.text)}`
  }
  if (message.type === "user") {
    if (isSteerText(message.text)) return `${STEER_LABEL}${stripSteerProvenance(message.text)}`
    const files = message.files?.map((file) => `[Attached ${file.mime}: ${file.name ?? displayPath(file.uri)}]`) ?? []
    const origin = message.origin
    if (origin?.via === "agent" && origin.relation === "peer") {
      const who = origin.label ?? origin.sessionID
      const room = origin.conversation !== undefined ? ", to the room" : ""
      return [`[Colleague ${who}${room}]: ${ColleagueNote.stripReplyNote(message.text)}`, ...files].join("\n")
    }
    return [`[User]: ${message.text}`, ...files].join("\n")
  }
  if (message.type === "assistant") {
    return message.content
      .flatMap((part) => {
        if (part.type === "text") {
          const text = stripAutomatedEcho(part.text)
          return text ? [`[Assistant]: ${text}`] : []
        }
        if (part.type === "reasoning") {
          const text = stripAutomatedEcho(part.text)
          return text ? [`[Assistant reasoning]: ${text}`] : []
        }
        const input = typeof part.state.input === "string" ? part.state.input : JSON.stringify(part.state.input)
        if (part.state.status === "completed")
          return [
            `[Assistant tool call]: ${part.name}(${input})`,
            `[Tool result]: ${output(serializeToolContent(part.state.content))}`,
          ]
        if (part.state.status === "error")
          return [`[Assistant tool call]: ${part.name}(${input})`, `[Tool error]: ${part.state.error.message}`]
        return [`[Assistant tool call]: ${part.name}(${input})`]
      })
      .join("\n")
  }
  if (message.type === "system") return `[System update]: ${message.text}`
  if (message.type === "synthetic") return `[Synthetic context]: ${message.text}`
  if (message.type === "shell") return `[Shell]: ${message.command}\n${output(message.output)}`
  return ""
}

export const settings = (override?: ConfigCompaction.Info) => {
  return (override === undefined ? [] : [override]).reduce<Settings>(
    (result, current) => ({
      auto: current.auto ?? result.auto,
      buffer: current.buffer ?? result.buffer,
      tokens: current.keep?.tokens ?? result.tokens,
      prune: current.prune ?? result.prune,
      summarize: current.summarize ?? result.summarize,
      threshold: current.threshold ?? result.threshold,
    }),
    {
      auto: true,
      buffer: DEFAULT_BUFFER,
      tokens: DEFAULT_KEEP_TOKENS,
      prune: false,
      summarize: true,
      threshold: DEFAULT_COMPACTION_THRESHOLD,
    },
  )
}

export const triggerAt = (input: {
  readonly context: number
  readonly promptCeilingTokens: number
  readonly thresholdPercent: number
}): number => {
  const percent = Math.max(1, Math.min(100, Math.trunc(input.thresholdPercent)))
  const byPercent = Math.max(1, Math.floor((input.context * percent) / 100))
  return Math.max(1, Math.min(input.promptCeilingTokens > 0 ? input.promptCeilingTokens : byPercent, byPercent))
}

export const SUMMARY_OPERATION =
  "Summarize above text, extracting key details, current work and the goal, required to continue work. Dont include system prompt."

export const buildInstruction = (previousSummary?: string) => {
  const source = "the conversation above"
  return [
    SUMMARY_OPERATION,
    previousSummary
      ? `Update the anchored summary in <previous-summary> using ${source}.
Preserve still-true details, remove stale details, and merge in the new facts.
<previous-summary>
${previousSummary}
</previous-summary>`
      : `Create a new anchored summary from ${source}.`,
    SUMMARY_TEMPLATE,
  ].join("\n\n")
}

export const BREAK_INSTRUCTION =
  "The agent was repeating the same steps without progress, and this summary replaces everything above it: no recent " +
  "steps are kept. Say plainly what was tried and that it did not work, so it is not tried again, and name the goal " +
  "and the next different approach."

export const breakNote = (file: string | undefined) =>
  "The earlier conversation was folded to break a loop: the same steps were being repeated without progress. " +
  "Do not repeat the last approach. Re-read the goal and your memos, then take one concrete, different action." +
  (file === undefined ? "" : ` The full earlier conversation is in ${file}.`)

export const RUNNING_SHELLS_HEADING = "You launched following commands:"
const RUNNING_SHELL_COMMAND_ECHO = 120

export const runningShellsBlock = (jobs: readonly RunningShell[]): string => {
  if (jobs.length === 0) return ""
  const line = (job: RunningShell) => {
    const command = job.command.length <= RUNNING_SHELL_COMMAND_ECHO ? job.command : `${job.command.slice(0, RUNNING_SHELL_COMMAND_ECHO).trimEnd()}…`
    return `- ${job.id}: ${command}`
  }
  return `\n\n${RUNNING_SHELLS_HEADING}\n${jobs.map(line).join("\n")}`
}

export const withRunningShells = (summary: string, block: string): string => {
  if (!block) return summary
  const stripped = summary.replace(/\n\nYou launched following commands:[\s\S]*$/, "").trimEnd()
  return `${stripped}${block}`
}

export const summaryWithinBudget = (text: string, budgetTokens: number, reportedTokens?: number) => {
  if (!Number.isFinite(budgetTokens) || budgetTokens <= 0) return false
  if (Token.estimate(text) > budgetTokens) return false
  return reportedTokens === undefined || !Number.isFinite(reportedTokens) || reportedTokens <= budgetTokens
}

export const trimSummaryHead = (
  text: string,
  budgetTokens: number,
  markLoss = false,
  measure = Token.estimate,
  marker = SUMMARY_HEAD_REMOVED,
) => {
  const value = text.trimEnd()
  if (!value || !Number.isFinite(budgetTokens) || budgetTokens <= 0) return ""
  const fits = (candidate: string) => measure(candidate) <= budgetTokens
  if (!markLoss && fits(value)) return value

  const suffix = (length: number) => {
    let start = value.length - length
    const code = value.charCodeAt(start)
    if (code >= 0xdc00 && code <= 0xdfff) start++
    return value.slice(start)
  }

  const withMarker = (length: number) => (length <= 0 ? marker : `${marker}\n${suffix(length)}`)
  const markerFits = fits(marker)
  let low = 0
  let high = value.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    const candidate = markerFits ? withMarker(middle) : suffix(middle)
    if (fits(candidate)) low = middle
    else high = middle - 1
  }
  if (low === 0) return markerFits ? marker : ""
  return markerFits ? withMarker(low) : suffix(low)
}

export const make = (dependencies: Dependencies) => {
  const config = settings(dependencies.override)
  const summarize = Effect.fn("SessionCompaction.summarize")(function* (input: {
    readonly request: LLMRequest
    readonly model: Model
    readonly outputTokens: number
    readonly sessionID: SessionSchema.ID
    readonly messageID: SessionMessage.ID
    readonly seat?: SessionScheduler.AdmitInput
    readonly guard?: SessionRunnerModel.DispatchGuard
  }) {
    const chunks: string[] = []
    let generatedChars = 0
    let checkpointChars = 0
    let checkpointAt = Date.now()
    let failed = false
    let failure: "provider-error" | "model-unavailable" | "no-free-slot" | "slice-ended" | undefined
    let overBudget = false
    let receivedChars = 0
    const characterCeiling = Math.max(4096, input.outputTokens * 16)
    let finish: FinishReason | undefined
    let reportedTokens: number | undefined
    const activity = ProviderStreamLiveness.pulse()
    const guardedStream = (request: LLMRequest) => {
      const source =
        input.guard === undefined
          ? dependencies.llm.stream(request)
          : Stream.unwrap(input.guard(Effect.sync(() => dependencies.llm.stream(request))))
      return source.pipe(
        Stream.takeWhile((event) => {
          if (LLMEvent.is.textDelta(event) || LLMEvent.is.reasoningDelta(event)) receivedChars += event.text.length
          overBudget = receivedChars > characterCeiling
          return !overBudget
        }),
        Stream.tap((event) => activity.advance(ProviderStreamLiveness.generatedChars(event))),
      )
    }

    const request = COMPACTION_REASONING_BUDGET <= 0 ? ProviderDispatch.withoutReasoning(input.request) : input.request
    const phases = ReasoningBudget.stream({
      request,
      stream: guardedStream,
      budget: COMPACTION_REASONING_BUDGET,
      prime: false,
    })
    const bounds = dependencies.liveness ?? ShortAnswer.shippedLiveness
    const announceGranted = Effect.suspend(() =>
      dependencies.events.publish(SessionEvent.Compaction.Granted, {
        sessionID: input.sessionID,
        messageID: input.messageID,
        timestamp: DateTime.makeUnsafe(Date.now()),
      }),
    )
    const generation = Effect.flatMap(announceGranted, () =>
      ProviderStreamLiveness
      .runForEach(
        phases,
        bounds.stallTimeoutMs,
        () => receivedChars > 0,
        (event) => {
          if (LLMEvent.is.providerError(event)) failed = true
          if (LLMEvent.is.textDelta(event)) {
            generatedChars += event.text.length
            chunks.push(event.text)
            return Effect.gen(function* () {
              yield* dependencies.events.publish(SessionEvent.Compaction.Delta, {
                sessionID: input.sessionID,
                messageID: input.messageID,
                timestamp: yield* DateTime.now,
                text: event.text,
              })
              const now = Date.now()
              if (generatedChars - checkpointChars < 512 && now - checkpointAt < 500) return
              checkpointChars = generatedChars
              checkpointAt = now
              yield* dependencies.events.publish(SessionEvent.Compaction.Progress, {
                sessionID: input.sessionID,
                messageID: input.messageID,
                timestamp: yield* DateTime.now,
                generatedChars,
              })
            })
          }
          if (event.type === "finish" || event.type === "step-finish") {
            finish = event.reason
            const visible = event.usage?.visibleOutputTokens
            if (visible !== undefined && Number.isFinite(visible) && visible > 0)
              reportedTokens = Math.max(reportedTokens ?? 0, visible)
          }
          return Effect.void
        },
        bounds.attemptTimeoutMs,
        bounds.prefillTimeoutMs,
        activity,
        characterCeiling * ProviderStreamLiveness.OUTPUT_CAP_SLACK,
      )
      .pipe(
        Effect.as(true),
        Effect.catchTags({
          "LLM.Error": () => Effect.sync(() => ((failure = "provider-error"), false)),
          "SessionRunnerModel.ModelUnavailableError": () => Effect.sync(() => ((failure = "model-unavailable"), false)),
        }),
      ),
    )
    const completed = yield* dependencies.scheduler !== undefined && input.seat !== undefined
      ? SessionScheduler.onSeat(dependencies.scheduler, input.seat, generation, {
          after: "mid-turn",
          wait: {
            ms: bounds.prefillTimeoutMs,
            onTimeout: Effect.sync(() => ((failure = "no-free-slot"), false)),
          },
          onRevoked: Effect.sync(() => ((failure = "slice-ended"), false)),
        })
      : generation
    if (failure === undefined && failed) failure = "provider-error"
    return {
      text: chunks.join(""),
      completed,
      failed,
      failure,
      overBudget,
      finish,
      reportedTokens,
      generatedChars,
    } as const
  })

  const pruneCheapTier = Effect.fn("SessionCompaction.prune")(function* (
    entries: readonly Entry[],
    imagePatchPixels?: number,
  ) {
    if (!config.prune) return entries
    const planned = CompactionPrune.plan(
      entries.map((entry) => entry.message),
      imagePatchPixels,
    )
    yield* Log.event("session.compaction.prune.planned", {
      "session.commit": planned.commit,
      "session.targets": planned.targets.length,
      "session.reclaim": planned.reclaim,
      "session.scanned": planned.scanned,
    })
    if (!planned.commit) return entries
    const erased = CompactionPrune.erase(
      entries.map((entry) => entry.message),
      planned,
      yield* DateTime.now,
    )
    return entries.map((entry, index) => ({ ...entry, message: erased[index]! }))
  })

  const saveFoldedChat = Effect.fnUntraced(function* (input: {
    readonly scratchFolder: string
    readonly text: string
    readonly sessionID: SessionSchema.ID
    readonly at: Date
  }) {
    const at = input.at
    return yield* Effect.tryPromise({
      try: async () => {
        return await OldContext.append({ scratchFolder: input.scratchFolder, at, text: input.text })
      },
      catch: (cause) => cause,
    }).pipe(
      Effect.tap((file) =>
        Log.event("session.compaction.folded.saved", {
          "session.id": String(input.sessionID),
          "compaction.folded.file": file,
          "compaction.folded.chars": input.text.length,
        }),
      ),
      Effect.catch((cause) =>
        Log.event("session.compaction.folded.unsaved", {
          "session.id": String(input.sessionID),
          "compaction.folded.chars": input.text.length,
          "compaction.folded.error": Log.fault(cause),
        }).pipe(Effect.as(undefined)),
      ),
    )
  })
  const compactAfterOverflow = Effect.fn("SessionCompaction.compactAfterOverflow")(function* (
    input: Input,
    reason: "auto" | "manual" = "auto",
  ) {
    const decline = (why: DeclineReason) => {
      input.onDecline?.(why)
      return false
    }
    const context = input.contextWindowTokens ?? input.model.route.defaults.limits?.context
    if (context === undefined || !Number.isFinite(context) || context <= 0) return decline("context-window-unknown")
    const maxResponse = ContextBudget.outputTokens(
      context,
      input.request.generation?.maxTokens ?? input.model.route.defaults.limits?.output,
    )
    const shells =
      input.runningShells ??
      (dependencies.runningShells === undefined ? [] : yield* dependencies.runningShells(input.sessionID))
    const shellsBlock = runningShellsBlock(shells)
    const operation = Message.user(
      `${buildInstruction()}${input.breakLoop === true ? `\n\n${BREAK_INSTRUCTION}` : ""}${shellsBlock}`,
    )
    const { fixed, prefixReserve, operationTokens } = foldPrices(input, operation)
    const window = Math.min(context, input.overflowTargetTokens ?? Number.POSITIVE_INFINITY)
    const replacementBudget = Math.max(1, window - fixed - maxResponse)
    const removedTokens = Math.max(0, Math.min(maxResponse + operationTokens, replacementBudget - maxResponse))
    const previous = input.entries.findLast((entry) => entry.message.type === "compaction")?.message
    const checkpoint = previous?.type === "compaction" ? previous : undefined
    const priorFile = checkpoint?.metadata?.["compaction.folded.file"]
    const prior = [
      typeof priorFile === "string" ? OldContext.tombstone(priorFile) : "",
      checkpoint?.summary ?? "",
      checkpoint?.recent ?? "",
    ]
      .filter(Boolean)
      .join("\n\n")
    const render = (entries: readonly Entry[], complete = true) =>
      [prior, ...entries.map((entry) => serializeMessage(entry.message, complete))].filter(Boolean).join("\n\n")
    const original = render(input.entries)
    if (!original.trim()) return decline("nothing-to-fold")
    const entries = yield* pruneCheapTier(input.entries, input.imagePatchPixels)
    const transcript = entries === input.entries ? original : render(entries)
    const archiveAt = DateTime.toDate(yield* DateTime.now)
    const archiveFile =
      input.scratchFolder === undefined ? undefined : OldContext.file({ scratchFolder: input.scratchFolder })
    const removed = trimSummaryHead(transcript, removedTokens, false)
    const replacementTokens = (summary: string, recent: string) =>
      PromptEstimate.whole(
        {
          ...input.request,
          system: [],
          tools: [],
          messages: [Message.user(OldContext.checkpoint({ summary, recent, file: archiveFile }))],
        },
        input.imagePatchPixels,
      )
    const headLimit = Math.max(0, window - maxResponse - operationTokens - prefixReserve)
    let keep = input.request.messages.length
    while (keep > 0) {
      const candidate = input.request.messages.slice(0, keep)
      if (PromptEstimate.whole({ ...input.request, messages: candidate }, input.imagePatchPixels) <= headLimit) break
      keep -= 1
    }
    const head = input.request.messages.slice(0, keep)
    const before = Token.estimate(original) + Math.max(0, input.replacedPrefixTokens ?? 0)
    const messageID = SessionMessage.ID.create()
    const decision = {
      "compaction.cause":
        reason === "manual" ? "manual" : input.overflowPromptTokens === undefined ? "threshold" : "overflow",
      "compaction.window": context,
      "compaction.max.response": maxResponse,
      "compaction.removed.tokens": removedTokens,
      "compaction.before.tokens": before,
      "compaction.entries": input.entries.length,
    }
    const prefixSeq = input.entries.reduce((highest, entry) => Math.max(highest, entry.seq), 0)
    const prefixHash = yield* dependencies.prefixHash(input.sessionID, prefixSeq)
    let settled = false
    const end = (
      payload: {
        readonly text: string
        readonly recent: string
        readonly failure?: string
        readonly generatedChars?: number
      },
      metadata?: Record<string, unknown>,
    ) =>
      Effect.suspend(() => {
        if (settled) return Effect.void
        settled = true
        return Effect.gen(function* () {
          yield* dependencies.events.publish(
            SessionEvent.Compaction.Ended,
            {
              sessionID: input.sessionID,
              messageID,
              timestamp: yield* DateTime.now,
              reason,
              prefixSeq,
              prefixHash,
              ...payload,
            },
            metadata === undefined ? undefined : { metadata: { ...decision, ...metadata } },
          )
        })
      })
    yield* dependencies.events.publish(
      SessionEvent.Compaction.Started,
      {
        sessionID: input.sessionID,
        messageID,
        timestamp: yield* DateTime.now,
        reason,
      },
      { metadata: decision },
    )
    let generatedChars = 0
    const cycle = Effect.gen(function* () {
      const canSummarize =
        config.summarize && input.summaryAllowed !== false && fixed + operationTokens + maxResponse <= window
      const request = LLM.updateRequest(input.request, {
        messages: [...head, operation],
        generation: { maxTokens: maxResponse },
      })
      const answer = canSummarize
        ? yield* summarize({
            request,
            model: input.model,
            outputTokens: maxResponse,
            sessionID: input.sessionID,
            messageID,
            seat: input.seat,
            guard: input.guard,
          })
        : undefined
      generatedChars = answer?.generatedChars ?? 0
      let summary = (answer?.text ?? "").trimEnd()
      let summaryFailure = !canSummarize ? "not-attempted" : answer?.failure
      if (summaryFailure === undefined && summary === "") summaryFailure = "empty-answer"
      let recent = input.breakLoop === true ? "" : removed
      const fits = (candidateSummary: string, candidateRecent: string) =>
        replacementTokens(candidateSummary, candidateRecent) <= replacementBudget
      for (let pass = 1; canSummarize && pass < MAX_COMPACTION_PASSES && !fits(summary, recent); pass += 1) {
        const folded = [summary, recent].filter(Boolean).join("\n\n")
        const nextRecent = trimSummaryHead(folded, removedTokens, false)
        const nextHead = folded.slice(0, folded.length - nextRecent.length)
        const next = yield* summarize({
          request: LLM.request({
            ...LLM.requestInput(input.request),
            messages: [Message.user(nextHead), operation],
            generation: { maxTokens: maxResponse },
          }),
          model: input.model,
          outputTokens: maxResponse,
          sessionID: input.sessionID,
          messageID,
          seat: input.seat,
          guard: input.guard,
        })
        generatedChars += next.generatedChars
        summary = next.text.trimEnd()
        summaryFailure = next.failure ?? (summary === "" ? "empty-answer" : undefined)
        recent = nextRecent
      }
      const mode: Outcome["mode"] = summary === "" ? "deterministic" : "semantic"
      if (input.breakLoop === true && summary === "") summary = breakNote(archiveFile)
      const committed = withRunningShells(summary, shellsBlock)
      const saved =
        input.scratchFolder === undefined
          ? undefined
          : yield* saveFoldedChat({
              scratchFolder: input.scratchFolder,
              text: original,
              sessionID: input.sessionID,
              at: archiveAt,
            })
      yield* end(
        { text: committed, recent, generatedChars },
        {
          "compaction.mode": mode,
          "compaction.after.tokens": replacementTokens(committed, recent),
          "compaction.folded.chars": original.length,
          "compaction.folded.file": saved ?? null,
          "compaction.summary.chars": committed.length,
          "compaction.recent.chars": recent.length,
          "compaction.break": input.breakLoop === true,
          "compaction.summary.failure": summaryFailure ?? null,
        },
      )
      input.onOutcome?.({ mode })
      return true
    })
    return yield* cycle.pipe(
      Effect.onExit((exit) =>
        end({
          text: "",
          recent: "",
          generatedChars,
          failure: Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause) ? "interrupted" : "faulted",
        }).pipe(Effect.ignore),
      ),
    )
  })
  const compactIfNeeded = Effect.fn("SessionCompaction.compactIfNeeded")(function* (input: Input) {
    const decline = (why: DeclineReason) => {
      input.onDecline?.(why)
      return false
    }
    if (!config.auto) return decline("auto-disabled")
    const context = input.contextWindowTokens ?? input.model.route.defaults.limits?.context
    if (context === undefined || context <= 0) return decline("context-window-unknown")
    const maxResponse = ContextBudget.outputTokens(
      context,
      input.request.generation?.maxTokens ?? input.model.route.defaults.limits?.output,
    )
    const shells =
      input.runningShells ??
      (dependencies.runningShells === undefined ? [] : yield* dependencies.runningShells(input.sessionID))
    const { fixed, operationTokens } = foldPrices(
      input,
      Message.user(`${buildInstruction()}${runningShellsBlock(shells)}`),
    )
    const promptEstimate = input.promptEstimate ?? PromptEstimate.unsupported(input.request, input.imagePatchPixels)
    const estimatedWithMargin = PromptEstimate.withMargin(promptEstimate)
    const threshold = Math.max(1, context - maxResponse - operationTokens)
    yield* Log.event("session.compaction.threshold", {
      "session.id": String(input.sessionID),
      "compaction.fixed": fixed,
      "compaction.operation": operationTokens,
      "compaction.window": context,
      "compaction.estimated": promptEstimate.estimatedTokens,
      "compaction.estimation.margin": promptEstimate.marginTokens,
      "compaction.estimated-with-margin": estimatedWithMargin,
      "compaction.estimate.mode": promptEstimate.confidence === "whole" ? "full" : "anchored",
      "compaction.heuristic": promptEstimate.heuristicTokens,
      "compaction.anchor.reported": promptEstimate.anchorReportedTokens,
      "compaction.anchor.heuristic": promptEstimate.anchorHeuristicTokens,
      "compaction.anchor.delta": promptEstimate.deltaTokens,
      "compaction.anchor.growth": Math.round(promptEstimate.growth * 10_000) / 10_000,
      "compaction.anchor.low-confidence": promptEstimate.confidence === "low",
      "compaction.anchor.fallback": promptEstimate.fallback,
      "compaction.response.reserve": maxResponse,
      "compaction.prefix-cache.retention": input.prefixCacheRetentionTokens ?? 0,
      "compaction.threshold": threshold,
      "compaction.fires": estimatedWithMargin > threshold,
    })
    if (estimatedWithMargin <= threshold) return decline("under-threshold")
    if (
      promptEstimate.confidence !== "anchored" &&
      estimatedWithMargin <= PromptEstimate.dispatchCeiling(context, maxResponse)
    )
      return decline("unanchored-estimate")
    return yield* compactAfterOverflow({ ...input, runningShells: shells })
  })
  return {
    compactIfNeeded,
    compactAfterOverflow,

    settings: config,
  }
}
