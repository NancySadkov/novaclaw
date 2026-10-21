export * as ReasoningBudget from "./reasoning-budget"

import { Stream, Effect } from "effect"
import { LLM, LLMEvent, Message, Usage } from "@novaclaw/llm"
import type { Finish, FinishReason, LLMRequest, ProviderMetadata, StepFinish } from "@novaclaw/llm"
import { Token } from "../../util/token"
import { applySteerProvenance } from "../steer-provenance"
import { PostfixPrompt } from "./postfix-prompt"


const REASON_ID = "reasoning-0"
const TEXT_ID = "text-0"
const MID_RATIO = 0.7
const END_RATIO = 1.5
const HARD_RATIO = 2

export interface Nudges {
  readonly mid: string
  readonly end: string
  readonly exhausted: string
}

export const defaultNudges: Nudges = {
  mid: "I've used most of my reasoning budget — let me stop exploring and work towards a conclusion now.",
  end: "I've reached the end of my thinking budget. I'll stop reasoning and give the user my answer now.",
  exhausted:
    "You already spent your entire reasoning budget on this turn and did not reach an answer — your reasoning had begun repeating itself. Do NOT reason further. Answer the user directly now with your best current answer, or call a tool. If you are unsure, say briefly what you established and what is still unresolved.",
}

type Phase = "opening" | "mid" | "end" | "hard"

interface State {
  think: string
  reasoningStarted: boolean
  reasoningEnded: boolean
  inAnswer: boolean
  checkpointHit: boolean
  done: boolean
  finish: FinishReason
  reportedUsage: Usage[]
  phaseUsage: Usage | undefined
  phaseTerminals: Array<StepFinish | Finish>
  unreportedPhases: number
  stop: boolean
}

const sumComplete = (usage: readonly Usage[], select: (value: Usage) => number | undefined) => {
  if (usage.length === 0) return undefined
  const values = usage.map(select)
  if (values.some((value) => value === undefined)) return undefined
  return values.reduce<number>((total, value) => total + value!, 0)
}

export const aggregateUsage = (reported: readonly Usage[], unreportedPhases: number): Usage | undefined => {
  if (reported.length === 0 && unreportedPhases === 0) return undefined
  if (reported.length === 1 && unreportedPhases === 0) return reported[0]
  const lastMetadata = reported.at(-1)?.providerMetadata
  const phaseMetadata = reported.flatMap((usage) =>
    usage.providerMetadata === undefined ? [] : [usage.providerMetadata],
  )
  const providerMetadata: ProviderMetadata = {
    ...(lastMetadata ?? {}),
    novaclaw: {
      ...(lastMetadata?.["novaclaw"] ?? {}),
      reasoningBudget: {
        reportedPhases: reported.length,
        unreportedPhases,
        ...(phaseMetadata.length === 0 ? {} : { phaseUsageProviderMetadata: phaseMetadata }),
      },
    },
  }
  return new Usage({
    inputTokens: sumComplete(reported, (usage) => usage.inputTokens),
    outputTokens: sumComplete(reported, (usage) => usage.outputTokens),
    nonCachedInputTokens: sumComplete(reported, (usage) => usage.nonCachedInputTokens),
    cacheReadInputTokens: sumComplete(reported, (usage) => usage.cacheReadInputTokens),
    cacheWriteInputTokens: sumComplete(reported, (usage) => usage.cacheWriteInputTokens),
    reasoningTokens: sumComplete(reported, (usage) => usage.reasoningTokens),
    totalTokens: sumComplete(reported, (usage) => usage.totalTokens),
    providerMetadata,
  })
}

export interface Input<E, R> {
  readonly request: LLMRequest
  readonly preparedOpening?: LLMRequest
  readonly stream: (request: LLMRequest, observation: { readonly anchorable: boolean }) => Stream.Stream<LLMEvent, E, R>
  readonly budget: number
  readonly prime?: boolean
  readonly nudges?: Nudges
}

export const openingRequest = (input: {
  readonly request: LLMRequest
  readonly budget: number
  readonly nudges?: Nudges
}): LLMRequest => input.request

export const stream = <E, R>(input: Input<E, R>): Stream.Stream<LLMEvent, E, R> => {
  const nudges = input.nudges ?? defaultNudges
  const opening = input.preparedOpening ?? input.request
  const state: State = {
    think: "",
    reasoningStarted: false,
    reasoningEnded: false,
    inAnswer: false,
    checkpointHit: false,
    done: false,
    finish: "stop",
    reportedUsage: [],
    phaseUsage: undefined,
    phaseTerminals: [],
    unreportedPhases: 0,
    stop: false,
  }
  let checkpoint = Infinity
  const reasoningTokens = () => Token.estimateFromChars(state.think.length)

  const emitReasoning = (text: string): LLMEvent[] => {
    const out: LLMEvent[] = []
    if (!state.reasoningStarted) {
      out.push(LLMEvent.reasoningStart({ id: REASON_ID }))
      state.reasoningStarted = true
    }
    state.think += text
    out.push(LLMEvent.reasoningDelta({ id: REASON_ID, text }))
    return out
  }

  const beginAnswer = (out: LLMEvent[]): void => {
    if (state.inAnswer) return
    if (state.reasoningStarted && !state.reasoningEnded) {
      out.push(LLMEvent.reasoningEnd({ id: REASON_ID }))
      state.reasoningEnded = true
    }
    out.push(LLMEvent.textStart({ id: TEXT_ID }))
    state.inAnswer = true
  }

  const transform = (event: LLMEvent): LLMEvent[] => {
    if (LLMEvent.is.reasoningDelta(event)) {
      if (!state.inAnswer && Number.isFinite(checkpoint)) {
        const room = Token.charsFromTokens(checkpoint) - state.think.length
        if (room <= 0) {
          state.checkpointHit = true
          return []
        }
        if (event.text.length > room) {
          const out = emitReasoning(event.text.slice(0, room))
          state.checkpointHit = true
          return out
        }
      }
      const out = emitReasoning(event.text)
      if (!state.inAnswer && reasoningTokens() >= checkpoint) state.checkpointHit = true
      return out
    }
    if (LLMEvent.is.textDelta(event)) {
      const out: LLMEvent[] = []
      beginAnswer(out)
      out.push(LLMEvent.textDelta({ id: TEXT_ID, text: event.text }))
      return out
    }
    if (LLMEvent.is.stepFinish(event) || LLMEvent.is.finish(event)) {
      state.finish = event.reason
      if (event.usage !== undefined) state.phaseUsage = event.usage
      state.phaseTerminals.push(event)
      return []
    }
    if (
      LLMEvent.is.stepStart(event) ||
      LLMEvent.is.reasoningStart(event) ||
      LLMEvent.is.reasoningEnd(event) ||
      LLMEvent.is.textStart(event) ||
      LLMEvent.is.textEnd(event)
    )
      return []
    if (LLMEvent.is.providerError(event)) {
      state.stop = true
      return [event]
    }
    const out: LLMEvent[] = []
    if (state.reasoningStarted && !state.reasoningEnded) {
      out.push(LLMEvent.reasoningEnd({ id: REASON_ID }))
      state.reasoningEnded = true
    }
    state.done = true
    out.push(event)
    return out
  }

  const finalize = (): Stream.Stream<LLMEvent, E, R> => {
    const out: LLMEvent[] = []
    if (state.reasoningStarted && !state.reasoningEnded) {
      out.push(LLMEvent.reasoningEnd({ id: REASON_ID }))
      state.reasoningEnded = true
    }
    if (state.inAnswer) out.push(LLMEvent.textEnd({ id: TEXT_ID }))
    const usage = aggregateUsage(state.reportedUsage, state.unreportedPhases)
    if (state.phaseTerminals.length === 0) {
      out.push(LLMEvent.stepFinish({ index: 0, reason: state.finish, usage }))
    } else {
      for (const terminal of state.phaseTerminals) {
        out.push(
          LLMEvent.is.stepFinish(terminal)
            ? LLMEvent.stepFinish({
                index: terminal.index,
                reason: terminal.reason,
                usage,
                providerMetadata: terminal.providerMetadata,
              })
            : LLMEvent.finish({
                reason: terminal.reason,
                usage,
                providerMetadata: terminal.providerMetadata,
              }),
        )
      }
    }
    return Stream.fromIterable(out)
  }

  const settlePhase = (): void => {
    if (state.phaseUsage !== undefined) state.reportedUsage.push(state.phaseUsage)
    if (state.checkpointHit) state.unreportedPhases++
  }

  const phaseRequest = (phase: Phase): LLMRequest => {
    const base = LLM.requestInput(opening)
    if (phase === "opening") return opening
    if (phase === "hard")
      return LLM.request({
        ...LLM.requestInput(PostfixPrompt.append(opening, applySteerProvenance(nudges.exhausted))),
        http: {
          ...(input.request.http ?? {}),
          body: {
            ...(input.request.http?.body ?? {}),
            chat_template_kwargs: {
              ...((input.request.http?.body?.["chat_template_kwargs"] as Record<string, unknown>) ?? {}),
              enable_thinking: false,
            },
          },
        },
      })
    const prefill = `<think>\n${state.think}\n`
    return LLM.request({
      ...base,
      messages: [...opening.messages, Message.assistant(prefill)],
      http: {
        ...(input.request.http ?? {}),
        body: {
          ...(input.request.http?.body ?? {}),
          continue_final_message: true,
          add_generation_prompt: false,
        },
      },
    })
  }

  const runPhase = (phase: Phase): Stream.Stream<LLMEvent, E, R> => {
    checkpoint =
      phase === "opening"
        ? input.budget * MID_RATIO
        : phase === "mid"
          ? input.budget
          : phase === "end"
            ? input.budget * END_RATIO
            : input.budget * HARD_RATIO
    state.checkpointHit = false
    state.phaseUsage = undefined
    state.phaseTerminals = []
    const source = input.stream(phaseRequest(phase), { anchorable: phase === "opening" }).pipe(
      Stream.flatMap((event) => Stream.fromIterable(transform(event))),
      Stream.takeUntil((event) => state.checkpointHit && LLMEvent.is.reasoningDelta(event)),
      Stream.concat(Stream.unwrap(Effect.sync(() => decide(phase)))),
    )
    return phase === "opening"
      ? source
      : source.pipe(
          Stream.catchCause(() => {
            settlePhase()
            state.finish = "error"
            state.phaseTerminals = []
            return finalize()
          }),
        )
  }

  const decide = (phase: Phase): Stream.Stream<LLMEvent, E, R> => {
    settlePhase()
    if (state.stop || state.done) return finalize()
    if (state.inAnswer) return finalize()
    if (state.checkpointHit) {
      if (phase === "opening") return prepend(emitReasoning("\n" + nudges.mid + "\n"), runPhase("mid"))
      if (phase === "mid") return prepend(emitReasoning("\n" + nudges.end + "\n"), runPhase("end"))
      if (phase === "end") return runPhase("hard")
      return finalize()
    }
    if (phase === "opening" || phase === "mid") return prepend(emitReasoning("\n" + nudges.end + "\n"), runPhase("end"))
    if (phase === "end") return runPhase("hard")
    return finalize()
  }

  return runPhase("opening")
}

const prepend = <E, R>(events: LLMEvent[], rest: Stream.Stream<LLMEvent, E, R>): Stream.Stream<LLMEvent, E, R> =>
  Stream.concat(Stream.fromIterable(events), rest)
