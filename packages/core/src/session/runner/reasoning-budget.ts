export * as ReasoningBudget from "./reasoning-budget"

import { Stream, Effect } from "effect"
import { LLM, LLMEvent, Usage } from "@novaclaw/llm"
import type { Finish, FinishReason, LLMRequest, ProviderMetadata, StepFinish } from "@novaclaw/llm"
import { Token } from "../../util/token"
import { CloseThinking } from "./close-thinking"
import { Emotion } from "../../emotion"
import { Visceral } from "../../visceral"
import { VisceralScan } from "../../visceral/scan"
import { VISCERAL_PART_PREFIX, VISCERAL_THOUGHT_PREFIX } from "../notice"

const REASON_PREFIX = "reasoning"
export const FELT_PREFIX = "felt"
const TEXT_ID = "text-0"
const NUDGE_RATIO = 2 / 3
const CLOSE_TAG = "</think>"

export const resolve = (
  configured: number | "unlimited" | undefined,
  modelDefault: number | undefined,
): number | undefined => (configured === "unlimited" ? undefined : (configured ?? modelDefault))

export const nudge = (percent: number) => `I have consumed ${percent}% of my thinking budget, I must act soon.`

type Phase = "opening" | "continue" | "close"

export type Channel = "thinking" | "speaking"

export interface Heard {
  readonly channel: Channel
  readonly sentences: readonly string[]
}

export interface Pace {
  readonly temperature: number | undefined
  readonly read: (heard: Heard) => Effect.Effect<number | undefined>
}

export interface Viscera {
  readonly arity: VisceralScan.Arity
  readonly run: (call: VisceralScan.Call, channel: Channel) => Effect.Effect<string>
  readonly sensed: () => boolean
  readonly feel: Effect.Effect<readonly string[]>
  readonly continues: boolean
  readonly acknowledged: (call: VisceralScan.Call) => boolean
  readonly syntax?: VisceralScan.Syntax
  readonly confirms?: (call: VisceralScan.Call) => boolean
  readonly awaited?: (call: VisceralScan.Call) => boolean
}

const MAX_VISCERAL_CUTS = 6
const MAX_VISCERAL_RESTARTS = 3
const SENSE_PATIENCE_EVENTS = 12

const PACE_STRIDE_MAX = 8
const PACE_SENTENCE_CHARS = 400

const partialCloseTag = (text: string): number => {
  for (let length = Math.min(CLOSE_TAG.length - 1, text.length); length > 0; length--)
    if (CLOSE_TAG.startsWith(text.slice(text.length - length))) return length
  return 0
}

interface State {
  answering: boolean
  serverSplits: boolean
  carry: string
  startMetadata: ProviderMetadata | undefined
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
  answerText: string
  paceCut: boolean
  paceMark: Record<Channel, number>
  paceHeard: string[]
  paceChannel: Channel
  paceHeardChannel: Channel
  paceStride: number
  temperature: number | undefined
  streamThought: boolean
  visceralCall: { readonly call: VisceralScan.Call; readonly channel: Channel } | undefined
  lateCalls: Array<{ readonly call: VisceralScan.Call; readonly channel: Channel }>
  senseCut: boolean
  senseWaited: number
  visceralParts: number
  thoughtRuns: string[]
  reasonID: string
  reasonParts: number
  feltParts: number
  whispered: string[]
  lead: string
  leadDone: boolean
  afterEcho: boolean
  inline: { readonly call: VisceralScan.Call; readonly channel: Channel; readonly rest: string } | undefined
  cuts: number
  answered: Map<string, string>
  restarted: boolean
  asideID: string | undefined
  awaitingConfirmation: string | undefined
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
  readonly pace?: Pace
  readonly viscera?: Viscera
}

export const openingRequest = (input: { readonly request: LLMRequest; readonly budget: number }): LLMRequest =>
  input.budget <= 0 ? CloseThinking.answerNow(input.request) : input.request

export const stream = <E, R>(input: Input<E, R>): Stream.Stream<LLMEvent, E, R> => {
  const opening = input.preparedOpening ?? input.request
  const state: State = {
    answering: false,
    serverSplits: true,
    carry: "",
    startMetadata: undefined,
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
    answerText: "",
    paceCut: false,
    paceMark: { thinking: 0, speaking: 0 },
    paceHeard: [],
    paceChannel: "thinking",
    paceHeardChannel: "thinking",
    paceStride: 1,
    temperature: input.pace?.temperature,
    streamThought: false,
    visceralCall: undefined,
    lateCalls: [],
    senseCut: false,
    senseWaited: 0,
    visceralParts: 0,
    thoughtRuns: [],
    reasonID: `${REASON_PREFIX}-0`,
    reasonParts: 1,
    feltParts: 0,
    whispered: [],
    lead: "",
    leadDone: false,
    afterEcho: false,
    inline: undefined,
    cuts: 0,
    answered: new Map(),
    restarted: false,
    asideID: undefined,
    awaitingConfirmation: undefined,
  }
  const viscera = input.viscera
  const scannedNames: VisceralScan.Arity | undefined =
    viscera === undefined ? undefined : new Map([...viscera.arity, [Visceral.RESULT, 1]])
  const scanners: Record<Channel, VisceralScan.Scanner> | undefined =
    scannedNames === undefined
      ? undefined
      : {
          thinking: VisceralScan.scanner(scannedNames, viscera?.syntax),
          speaking: VisceralScan.scanner(scannedNames, viscera?.syntax),
        }
  const joiner = VisceralScan.joinerOf(viscera?.syntax ?? "tilde")

  const answeredJust: Record<Channel, boolean> = { thinking: false, speaking: false }

  const scan = (channel: Channel, generated: string) => {
    let visible = ""
    let rest = generated
    let adjacent = answeredJust[channel]
    answeredJust[channel] = false
    while (scanners !== undefined && rest !== "") {
      const fed = scanners[channel].feed(rest)
      visible += fed.visible
      if (fed.call === undefined) {
        if (adjacent && fed.visible.trim() === "" && !scanners[channel].idle()) answeredJust[channel] = true
        break
      }
      rest = rest.slice(fed.accepted.length)
      if (fed.call.name !== Visceral.RESULT) return { visible, call: fed.call, rest }
      if (!(adjacent && fed.visible.trim() === "")) visible += fed.call.source
      adjacent = false
    }
    return { visible, call: undefined, rest: "" }
  }

  const once = (call: VisceralScan.Call, channel: Channel): Effect.Effect<string> => {
    if (viscera?.confirms?.(call) === true) {
      if (state.awaitingConfirmation !== call.source) {
        state.awaitingConfirmation = call.source
        return Effect.succeed(Visceral.confirmation(viscera.syntax))
      }
      state.awaitingConfirmation = undefined
      return viscera.run(call, channel)
    }
    state.awaitingConfirmation = undefined
    const known = state.answered.get(call.source)
    if (known !== undefined || viscera === undefined) return Effect.succeed(known ?? "")
    return viscera.run(call, channel).pipe(
      Effect.tap((result) => Effect.sync(() => void state.answered.set(call.source, result))),
    )
  }

  const noted = (call: VisceralScan.Call, channel: Channel, rest: string): void => {
    if (viscera === undefined) return
    const uninterrupted =
      (viscera.acknowledged(call) && viscera.confirms?.(call) !== true) ||
      state.cuts >= (viscera.continues ? MAX_VISCERAL_CUTS : MAX_VISCERAL_RESTARTS) ||
      (!viscera.continues && state.answered.has(call.source))
    if (uninterrupted) state.inline = { call, channel, rest }
    else state.visceralCall = { call, channel }
  }
  const cut = () => state.paceCut || state.visceralCall !== undefined || state.senseCut
  let checkpoint = Infinity
  const reasoningTokens = () => Token.estimateFromChars(state.think.length)

  const textOf = (channel: Channel) => (channel === "thinking" ? state.think : state.answerText)

  const keep = (channel: Channel, sentence: string): void => {
    if (!Emotion.hasWords(sentence)) return
    if (state.paceHeard.length === 0) state.paceHeardChannel = channel
    state.paceHeard.push(sentence.slice(0, PACE_SENTENCE_CHARS))
  }

  const keepTail = (channel: Channel): void => {
    const text = textOf(channel)
    keep(channel, text.slice(state.paceMark[channel]).trim())
    state.paceMark[channel] = text.length
  }

  const hear = (channel: Channel): void => {
    if (input.pace === undefined) return
    if (channel !== state.paceChannel) {
      keepTail(state.paceChannel)
      state.paceChannel = channel
      if (state.paceHeard.length > 0 && !state.done) {
        state.paceCut = true
        return
      }
    }
    const text = textOf(channel)
    let start = state.paceMark[channel]
    for (const end of Emotion.sentenceEnds(text, start)) {
      keep(channel, text.slice(start, end).trim())
      start = end
    }
    state.paceMark[channel] = start
    if (!state.done && state.paceHeard.length >= state.paceStride) state.paceCut = true
  }

  const heardSoFar = (final: boolean): Heard | undefined => {
    if (final) keepTail(state.paceChannel)
    const sentences = state.paceHeard
    state.paceHeard = []
    return sentences.length === 0 ? undefined : { channel: state.paceHeardChannel, sentences }
  }

  const atTemperature = (request: LLMRequest): LLMRequest =>
    state.temperature === undefined
      ? request
      : LLM.request({
          ...LLM.requestInput(request),
          generation: { ...(request.generation ?? {}), temperature: state.temperature },
        })

  const emitReasoning = (generated: string, own = true): LLMEvent[] => {
    const scanned = own && scanners !== undefined ? scan("thinking", generated) : undefined
    const text = scanned === undefined ? generated : scanned.visible + (scanned.call?.source ?? "")
    if (scanned?.call !== undefined) noted(scanned.call, "thinking", scanned.rest)
    if (text === "") return []
    const out: LLMEvent[] = []
    if (!state.reasoningStarted) {
      out.push(LLMEvent.reasoningStart({ id: state.reasonID, providerMetadata: state.startMetadata }))
      state.reasoningStarted = true
    }
    state.think += text
    out.push(LLMEvent.reasoningDelta({ id: state.reasonID, text }))
    if (own) hear("thinking")
    else state.paceMark.thinking = state.think.length
    return out
  }

  const aside = (text: string, prefix = VISCERAL_PART_PREFIX): LLMEvent[] => {
    const id = `${prefix}${state.visceralParts++}`
    return [LLMEvent.reasoningStart({ id }), LLMEvent.reasoningDelta({ id, text }), LLMEvent.reasoningEnd({ id })]
  }

  const thinks = (): boolean =>
    !state.inAnswer && !state.answering && !state.reasoningEnded && CloseThinking.thinkingEnabled(opening)

  const inject = (text: string, record = text): LLMEvent[] => {
    if (thinks()) {
      scanners?.thinking.settle()
      state.thoughtRuns.push(record)
      return emitReasoning(text, false)
    }
    const out: LLMEvent[] = []
    beginAnswer(out)
    state.answerText += text
    state.paceMark.speaking = state.answerText.length
    scanners?.speaking.settle()
    out.push(...aside(record))
    return out
  }

  const endThought = (): LLMEvent[] => {
    const thought = scanners?.thinking.end()
    if (thought === undefined) return []
    if (thought.call !== undefined && thought.call.name !== Visceral.RESULT)
      state.lateCalls.push({ call: thought.call, channel: "thinking" })
    if (thought.visible === "" || !state.reasoningStarted || state.reasoningEnded) return []
    state.think += thought.visible
    return [LLMEvent.reasoningDelta({ id: state.reasonID, text: thought.visible })]
  }

  const beginAnswer = (out: LLMEvent[]): void => {
    if (state.inAnswer) return
    state.awaitingConfirmation = undefined
    out.push(...endThought())
    if (state.reasoningStarted && !state.reasoningEnded) {
      out.push(LLMEvent.reasoningEnd({ id: state.reasonID }))
      state.reasoningEnded = true
    }
    out.push(LLMEvent.textStart({ id: TEXT_ID }))
    state.inAnswer = true
  }

  const unechoed = (generated: string): string | undefined => {
    if (state.afterEcho) {
      const rest = generated.replace(/^\s+/, "")
      if (rest === "") return ""
      state.afterEcho = false
      return rest
    }
    if (state.leadDone || state.whispered.length === 0) return generated
    state.lead += generated
    const head = state.lead.replace(/^\s+/, "")
    for (const said of state.whispered) {
      if (head.startsWith(said)) {
        state.leadDone = true
        state.lead = ""
        const rest = head.slice(said.length).replace(/^\s+/, "")
        state.afterEcho = rest === ""
        return rest
      }
      if (said.startsWith(head)) return undefined
    }
    state.leadDone = true
    const held = state.lead
    state.lead = ""
    return held
  }

  const answer = (spoken: string): LLMEvent[] => {
    const generated = unechoed(spoken)
    if (generated === undefined || generated === "") return []
    const scanned = scanners === undefined ? undefined : scan("speaking", generated)
    const text = scanned === undefined ? generated : scanned.visible + (scanned.call?.source ?? "")
    const visible = scanned === undefined ? generated : scanned.visible
    if (scanned?.call !== undefined) noted(scanned.call, "speaking", scanned.rest)
    const out: LLMEvent[] = []
    closeAside(out)
    beginAnswer(out)
    if (visible !== "") out.push(LLMEvent.textDelta({ id: TEXT_ID, text: visible }))
    state.answerText += text
    hear("speaking")
    return out
  }

  const closeAside = (out: LLMEvent[]): void => {
    if (state.asideID === undefined) return
    out.push(LLMEvent.reasoningEnd({ id: state.asideID }))
    state.asideID = undefined
  }

  const afterthought = (text: string): LLMEvent[] => {
    if (text === "") return []
    const out: LLMEvent[] = []
    if (state.asideID === undefined) {
      state.asideID = `${VISCERAL_PART_PREFIX}${state.visceralParts++}`
      out.push(LLMEvent.reasoningStart({ id: state.asideID }))
    }
    out.push(LLMEvent.reasoningDelta({ id: state.asideID, text }))
    return out
  }

  const releaseLead = (): LLMEvent[] => {
    if (state.leadDone || state.lead === "") return []
    const held = state.lead
    state.lead = ""
    state.leadDone = true
    return answer(held)
  }

  const endScan = (): LLMEvent[] => {
    if (scanners === undefined) return releaseLead()
    const out: LLMEvent[] = [...releaseLead()]
    closeAside(out)
    for (const record of state.thoughtRuns.splice(0)) out.push(...aside(record, VISCERAL_THOUGHT_PREFIX))
    if (state.inline !== undefined) {
      state.lateCalls.push({ call: state.inline.call, channel: state.inline.channel })
      state.inline = undefined
    }
    out.push(...endThought())
    const spoken = scanners.speaking.end()
    if (spoken.call !== undefined && spoken.call.name !== Visceral.RESULT)
      state.lateCalls.push({ call: spoken.call, channel: "speaking" })
    if (spoken.visible !== "") out.push(LLMEvent.textDelta({ id: TEXT_ID, text: spoken.visible }))
    return out
  }

  const noticeSense = (): void => {
    if (viscera === undefined || scanners === undefined || state.done || cut() || state.checkpointHit) return
    if (!thinks() || state.think.trim() === "") return
    if (!viscera.sensed()) return
    if (!scanners.thinking.idle()) return
    state.senseWaited++
    if (/\s$/.test(state.think) || state.senseWaited > SENSE_PATIENCE_EVENTS) state.senseCut = true
  }

  const reason = (text: string): LLMEvent[] => {
    if (state.inAnswer || !Number.isFinite(checkpoint)) return emitReasoning(text)
    const room = Token.charsFromTokens(checkpoint) - state.think.length
    if (room <= 0) {
      state.checkpointHit = true
      return []
    }
    const out = emitReasoning(text.length > room ? text.slice(0, room) : text)
    if (text.length > room || reasoningTokens() >= checkpoint) state.checkpointHit = true
    return out
  }

  const splitContinuedThought = (text: string): LLMEvent[] => {
    const pending = state.carry + text
    const close = pending.indexOf(CLOSE_TAG)
    if (close >= 0) {
      state.carry = ""
      state.serverSplits = true
      return [...reason(pending.slice(0, close)), ...answer(pending.slice(close + CLOSE_TAG.length).replace(/^\s+/, ""))]
    }
    if (state.streamThought) {
      const held = partialCloseTag(pending)
      state.carry = pending.slice(pending.length - held)
      return reason(pending.slice(0, pending.length - held))
    }
    if (Token.estimateFromChars(state.think.length + pending.length) < checkpoint) {
      state.carry = pending
      return []
    }
    state.carry = ""
    return reason(pending)
  }

  const heldAsAnswer = (): LLMEvent[] => {
    const held = state.carry
    state.carry = ""
    return answer(held.replace(/^\s+/, ""))
  }

  const transform = (event: LLMEvent): LLMEvent[] => {
    if (cut()) return []
    if (LLMEvent.is.reasoningDelta(event)) {
      state.serverSplits = true
      if (state.restarted && state.inAnswer) return afterthought(event.text)
      const out = state.answering ? answer(event.text) : reason(event.text)
      noticeSense()
      return out
    }
    if (LLMEvent.is.textDelta(event)) {
      const out = !state.serverSplits && !state.inAnswer ? splitContinuedThought(event.text) : answer(event.text)
      noticeSense()
      return out
    }
    if (LLMEvent.is.stepFinish(event) || LLMEvent.is.finish(event)) {
      state.finish = event.reason
      if (event.usage !== undefined) state.phaseUsage = event.usage
      state.phaseTerminals.push(event)
      return []
    }
    if (LLMEvent.is.reasoningStart(event)) {
      if (state.startMetadata === undefined) state.startMetadata = event.providerMetadata
      return []
    }
    if (
      LLMEvent.is.stepStart(event) ||
      LLMEvent.is.reasoningEnd(event) ||
      LLMEvent.is.textStart(event) ||
      LLMEvent.is.textEnd(event)
    )
      return []
    if (LLMEvent.is.providerError(event)) {
      state.stop = true
      return [event]
    }
    const out: LLMEvent[] = [...heldAsAnswer(), ...endScan()]
    if (state.reasoningStarted && !state.reasoningEnded) {
      out.push(LLMEvent.reasoningEnd({ id: state.reasonID }))
      state.reasoningEnded = true
    }
    state.done = true
    out.push(event)
    return out
  }

  const runLate = (): Effect.Effect<LLMEvent[]> =>
    Effect.gen(function* () {
      const out: LLMEvent[] = []
      if (viscera === undefined) return out
      while (state.lateCalls.length > 0) {
        const late = state.lateCalls.shift()!
        const result = yield* once(late.call, late.channel)
        out.push(...aside(late.call.source + joiner + result))
      }
      return out
    })

  const settleInline = (events: LLMEvent[]): Effect.Effect<LLMEvent[]> =>
    Effect.gen(function* () {
      const out = [...events]
      while (state.inline !== undefined && viscera !== undefined) {
        const { call, channel, rest } = state.inline
        state.inline = undefined
        const result = yield* once(call, channel)
        out.push(...inject(joiner + (/^\s/.test(rest) ? result : `${result} `), call.source + joiner + result))
        answeredJust[channel] = true
        if (rest !== "" && !cut()) out.push(...(channel === "thinking" ? reason(rest) : answer(rest)))
      }
      return out
    })

  const withLate = (events: LLMEvent[]): Stream.Stream<LLMEvent, E, R> => {
    if (state.inline !== undefined)
      return Stream.unwrap(settleInline(events).pipe(Effect.map((settled) => withLate(settled))))
    if (state.lateCalls.length === 0) return Stream.fromIterable(events)
    const last = events.length - 1
    return Stream.unwrap(
      runLate().pipe(
        Effect.map((late) => Stream.fromIterable([...events.slice(0, last), ...late, ...events.slice(last)])),
      ),
    )
  }

  const finalize = (): Stream.Stream<LLMEvent, E, R> => {
    const flushed = endScan()
    if (flushed.length === 0 && state.lateCalls.length === 0) return finalized([])
    return Stream.unwrap(runLate().pipe(Effect.map((late) => finalized([...flushed, ...late]))))
  }

  const finalized = (before: LLMEvent[]): Stream.Stream<LLMEvent, E, R> => {
    const out: LLMEvent[] = []
    if (before.some((event) => LLMEvent.is.textDelta(event))) beginAnswer(out)
    out.push(...before)
    if (state.reasoningStarted && !state.reasoningEnded) {
      out.push(LLMEvent.reasoningEnd({ id: state.reasonID }))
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
    const heard = input.pace === undefined ? undefined : heardSoFar(true)
    if (input.pace === undefined || heard === undefined) return Stream.fromIterable(out)
    return Stream.concat(
      Stream.fromIterable(out),
      Stream.unwrap(input.pace.read(heard).pipe(Effect.as(Stream.empty as Stream.Stream<LLMEvent, E, R>))),
    )
  }

  const settlePhase = (): void => {
    if (state.phaseUsage !== undefined) state.reportedUsage.push(state.phaseUsage)
    if (state.checkpointHit) state.unreportedPhases++
  }

  const phaseRequest = (phase: Phase): LLMRequest => {
    if (phase === "opening") return input.budget <= 0 ? CloseThinking.answerNow(opening) : opening
    return CloseThinking.continuing(opening, state.think, phase === "close")
  }

  const resumeRequest = (): LLMRequest =>
    state.inAnswer
      ? CloseThinking.resumingAnswer(opening, state.think, state.answerText)
      : CloseThinking.resumingThought(opening, state.think)

  const runPhase = (phase: Phase, resume = false): Stream.Stream<LLMEvent, E, R> => {
    checkpoint = phase === "opening" ? input.budget * NUDGE_RATIO : phase === "continue" ? input.budget : Infinity
    state.checkpointHit = false
    state.phaseUsage = undefined
    state.phaseTerminals = []
    const request = atTemperature(resume ? resumeRequest() : phaseRequest(phase))
    state.restarted = resume && viscera !== undefined && !viscera.continues
    state.answering = state.restarted ? false : resume ? state.inAnswer : CloseThinking.answeringNow(request)
    state.serverSplits = state.restarted ? true : resume ? state.inAnswer : phase !== "continue"
    state.streamThought = resume && !state.inAnswer && !state.restarted
    const source = input.stream(request, { anchorable: phase === "opening" && !resume }).pipe(
      Stream.takeWhile(() => !state.checkpointHit && !cut()),
      Stream.flatMap((event) => withLate(transform(event))),
      Stream.concat(Stream.unwrap(Effect.sync(() => decide(phase)))),
    )
    return phase === "opening" && !resume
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

  const repace = (phase: Phase): Stream.Stream<LLMEvent, E, R> => {
    state.paceCut = false
    state.carry = ""
    state.unreportedPhases++
    const heard = heardSoFar(false)
    if (input.pace === undefined || heard === undefined) return runPhase(phase, true)
    return Stream.unwrap(
      input.pace.read(heard).pipe(
        Effect.map((temperature) => {
          const next = temperature ?? state.temperature
          state.paceStride = next === state.temperature ? Math.min(PACE_STRIDE_MAX, state.paceStride * 2) : 1
          state.temperature = next
          return runPhase(phase, true)
        }),
      ),
    )
  }

  const feltThought = (notice: string): LLMEvent[] => {
    const out: LLMEvent[] = []
    scanners?.thinking.settle()
    const separator = state.think.endsWith("\n") ? "" : "\n"
    if (state.reasoningStarted && !state.reasoningEnded) {
      if (separator !== "") out.push(LLMEvent.reasoningDelta({ id: state.reasonID, text: separator }))
      out.push(LLMEvent.reasoningEnd({ id: state.reasonID }))
    }
    const id = `${FELT_PREFIX}-${state.feltParts++}`
    out.push(LLMEvent.reasoningStart({ id }), LLMEvent.reasoningDelta({ id, text: notice }), LLMEvent.reasoningEnd({ id }))
    state.whispered.push(notice)
    state.think += `${separator}${notice} `
    state.paceMark.thinking = state.think.length
    state.reasonID = `${REASON_PREFIX}-${state.reasonParts++}`
    state.reasoningStarted = false
    state.reasoningEnded = false
    return out
  }

  const sensations = (): Effect.Effect<LLMEvent[]> =>
    Effect.gen(function* () {
      if (viscera === undefined || state.done || !thinks() || !viscera.sensed()) return []
      const notice = Visceral.feltNotice(yield* viscera.feel)
      return notice === "" ? [] : feltThought(notice)
    })

  const react = (phase: Phase): Stream.Stream<LLMEvent, E, R> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const out: LLMEvent[] = []
        const pending = state.visceralCall
        state.visceralCall = undefined
        closeAside(out)
        if (pending !== undefined && viscera !== undefined) {
          state.cuts++
          const result = yield* once(pending.call, pending.channel)
          out.push(...inject(`${joiner}${result} `, pending.call.source + joiner + result))
        }
        const sensed = state.senseCut
        state.senseCut = false
        state.senseWaited = 0
        if (sensed) out.push(...(yield* sensations()))
        const resumes = !state.stop && !state.done && !state.checkpointHit && !state.paceCut
        if (resumes) {
          state.carry = ""
          state.unreportedPhases++
        }
        return prepend(out, resumes ? runPhase(phase, true) : decide(phase))
      }),
    )

  const closingCall = (): LLMEvent[] | undefined => {
    if (viscera === undefined || scanners === undefined || viscera.awaited === undefined) return undefined
    if (state.stop || state.done || state.checkpointHit) return undefined
    const channel: Channel = state.inAnswer ? "speaking" : "thinking"
    if (scanners[channel].idle()) return undefined
    const ended = scanners[channel].end()
    const written = ended.call === undefined ? ended.visible : ended.call.source
    const out: LLMEvent[] = []
    const awaited =
      ended.call !== undefined &&
      ended.call.name !== Visceral.RESULT &&
      viscera.awaited(ended.call) &&
      state.cuts < (viscera.continues ? MAX_VISCERAL_CUTS : MAX_VISCERAL_RESTARTS) &&
      !state.answered.has(ended.call.source)
    if (channel === "thinking") out.push(...emitReasoning(written, false))
    else {
      state.answerText += written
      if (ended.call === undefined && written !== "") out.push(LLMEvent.textDelta({ id: TEXT_ID, text: written }))
    }
    if (ended.call === undefined || ended.call.name === Visceral.RESULT) return out
    if (awaited) state.visceralCall = { call: ended.call, channel }
    else state.lateCalls.push({ call: ended.call, channel })
    return out
  }

  const decide = (phase: Phase): Stream.Stream<LLMEvent, E, R> => {
    if (state.visceralCall !== undefined || state.senseCut) return react(phase)
    if (state.paceCut && !state.stop && !state.done && !state.checkpointHit) return repace(phase)
    const closing = closingCall()
    if (closing !== undefined) return prepend(closing, state.visceralCall !== undefined ? react(phase) : settle(phase))
    return settle(phase)
  }

  const settle = (phase: Phase): Stream.Stream<LLMEvent, E, R> => {
    state.paceCut = false
    const carried = state.checkpointHit ? [] : heldAsAnswer()
    state.carry = ""
    settlePhase()
    if (state.stop || state.done || state.inAnswer || state.answering || phase === "close" || carried.length > 0)
      return prepend(carried, finalize())
    if (!Number.isFinite(input.budget)) return prepend(carried, finalize())
    if (state.checkpointHit && phase === "opening") {
      const percent = Math.round((100 * reasoningTokens()) / input.budget)
      return prepend([...carried, ...emitReasoning("\n" + nudge(percent) + "\n")], runPhase("continue"))
    }
    return prepend(carried, runPhase("close"))
  }

  return runPhase("opening")
}

const prepend = <E, R>(events: LLMEvent[], rest: Stream.Stream<LLMEvent, E, R>): Stream.Stream<LLMEvent, E, R> =>
  Stream.concat(Stream.fromIterable(events), rest)
