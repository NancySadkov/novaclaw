export * as ReasoningBudget from "./reasoning-budget"

import { OwnVoice } from "../../visceral/own-voice"
import { Stream, Effect } from "effect"
import { LLM, LLMEvent, Usage } from "@novaclaw/llm"
import type { Finish, FinishReason, LLMRequest, ProviderMetadata, StepFinish } from "@novaclaw/llm"
import { Token } from "../../util/token"
import { CloseThinking } from "./close-thinking"
import { Sentence } from "../../sentence"
import { Visceral } from "../../visceral"
import { VisceralScan } from "../../visceral/scan"
import { VisceralTools } from "../../visceral/tools"
import { FELT_PART_PREFIX, VISCERAL_PART_PREFIX, VISCERAL_THOUGHT_PREFIX, visceralCallID } from "../notice"

const REASON_PREFIX = "reasoning"
export const FELT_PREFIX = FELT_PART_PREFIX
const OWN_WORDS_MIN = 12
const ownWords = (text: string): string[] => {
  const words = text.trim().replace(/\s+I$/, "").trim()
  return words.length >= OWN_WORDS_MIN ? [words] : []
}
const FELT_SEGMENT = /\*[^*\n]{4,}\*/g
const TEXT_PREFIX = "text-"
const NUDGE_RATIO = 2 / 3
const CLOSE_TAG = "</think>"
export const ACT_PREFILL = `\n\n${VisceralScan.MARK}`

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
  readonly words?: Visceral.Words
  readonly run: (call: VisceralScan.Call, channel: Channel) => Effect.Effect<string>
  readonly sensed: () => boolean
  readonly feel: Effect.Effect<readonly Visceral.Sensed[]>
  readonly continues: boolean
  readonly acknowledged: (call: VisceralScan.Call) => boolean
  readonly confirms?: (call: VisceralScan.Call) => boolean
  readonly awaited?: (call: VisceralScan.Call) => boolean
  readonly handsOff?: (call: VisceralScan.Call) => boolean
  readonly defers?: (call: VisceralScan.Call) => boolean
  readonly handsOffThought?: (call: VisceralScan.Call) => boolean
  readonly felt?: readonly string[]
  readonly transcribe?: (markup: string) => string | undefined
  readonly writing?: (open: VisceralScan.Open | undefined) => void
  readonly opens?: (name: string) => { readonly name: string; readonly visceral: string } | undefined
  readonly mustAct?: boolean
  readonly native?: (
    call: VisceralScan.Call,
  ) => { readonly name: string; readonly input: Record<string, unknown>; readonly visceral?: string } | undefined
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
  textID: string
  textParts: number
  textOpen: boolean
  checkpointHit: boolean
  done: boolean
  finish: FinishReason
  reportedUsage: Usage[]
  phaseUsage: Usage | undefined
  phaseTerminals: Array<StepFinish | Finish>
  unreportedPhases: number
  unreportedOutput: StreamedOutput
  phaseStreamed: StreamedOutput
  stop: boolean
  failedResume: boolean
  failedShown: Set<string>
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
  felt: string[]
  copyHold: string
  replyHold: string
  lead: string
  leadDone: boolean
  afterEcho: boolean
  inline:
    | { readonly call: VisceralScan.Call; readonly channel: Channel; readonly rest: string; readonly deferred?: boolean }
    | undefined
  outcomeHold: { readonly channel: Channel; readonly text: string } | undefined
  deferred: VisceralScan.Call[]
  cuts: number
  answered: Map<string, string>
  restarted: boolean
  asideID: string | undefined
  awaitingConfirmation: string | undefined
  answerAlone: boolean
  prodded: boolean
  prefillTail: string
  phaseOutput: number
  handed: VisceralScan.Call | undefined
  trailing: LLMEvent[]
  handoffs: number
  shownEnd: string
  opening: Record<Channel, Opening | undefined>
  started: Map<VisceralScan.Call, Opening>
  early: LLMEvent[]
}

interface Opening {
  readonly id: string
  readonly name: string
  readonly written: string
}

const UNFINISHED_CALL = "The call was not finished"

type StreamedOutput = { reasoningChars: number; textChars: number }

const sumComplete = (usage: readonly Usage[], select: (value: Usage) => number | undefined) => {
  if (usage.length === 0) return undefined
  const values = usage.map(select)
  if (values.some((value) => value === undefined)) return undefined
  return values.reduce<number>((total, value) => total + value!, 0)
}

const withStreamed = (reported: number | undefined, streamedTokens: number) =>
  streamedTokens === 0 ? reported : (reported ?? 0) + streamedTokens

export const aggregateUsage = (
  reported: readonly Usage[],
  unreportedPhases: number,
  unreportedOutput: StreamedOutput = { reasoningChars: 0, textChars: 0 },
): Usage | undefined => {
  if (reported.length === 0 && unreportedPhases === 0) return undefined
  if (reported.length === 1 && unreportedPhases === 0) return reported[0]
  const streamedReasoning = Token.estimateFromChars(unreportedOutput.reasoningChars)
  const streamedOutput = streamedReasoning + Token.estimateFromChars(unreportedOutput.textChars)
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
        ...(streamedOutput === 0 ? {} : { estimatedUnreportedOutputTokens: streamedOutput }),
        ...(phaseMetadata.length === 0 ? {} : { phaseUsageProviderMetadata: phaseMetadata }),
      },
    },
  }
  return new Usage({
    inputTokens: sumComplete(reported, (usage) => usage.inputTokens),
    outputTokens: withStreamed(sumComplete(reported, (usage) => usage.outputTokens), streamedOutput),
    nonCachedInputTokens: sumComplete(reported, (usage) => usage.nonCachedInputTokens),
    cacheReadInputTokens: sumComplete(reported, (usage) => usage.cacheReadInputTokens),
    cacheWriteInputTokens: sumComplete(reported, (usage) => usage.cacheWriteInputTokens),
    reasoningTokens: withStreamed(sumComplete(reported, (usage) => usage.reasoningTokens), streamedReasoning),
    totalTokens: withStreamed(sumComplete(reported, (usage) => usage.totalTokens), streamedOutput),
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
    textID: `${TEXT_PREFIX}0`,
    textParts: 0,
    textOpen: false,
    checkpointHit: false,
    done: false,
    finish: "stop",
    reportedUsage: [],
    phaseUsage: undefined,
    phaseTerminals: [],
    unreportedPhases: 0,
    unreportedOutput: { reasoningChars: 0, textChars: 0 },
    phaseStreamed: { reasoningChars: 0, textChars: 0 },
    stop: false,
    failedResume: false,
    failedShown: new Set(),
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
    felt: (input.viscera?.felt ?? [])
      .map((text) => text.trim())
      .filter((text) => text.length >= 4 && !text.includes(Visceral.FELT_MARK))
      .flatMap((text) => [`${Visceral.FELT_MARK}${text}${Visceral.FELT_MARK}`, ...ownWords(text)]),
    copyHold: "",
    replyHold: "",
    lead: "",
    leadDone: false,
    afterEcho: false,
    inline: undefined,
    outcomeHold: undefined,
    cuts: 0,
    answered: new Map(),
    restarted: false,
    asideID: undefined,
    awaitingConfirmation: undefined,
    answerAlone: false,
    prodded: false,
    prefillTail: "",
    phaseOutput: 0,
    handed: undefined,
    deferred: [],
    trailing: [],
    handoffs: 0,
    shownEnd: "",
    opening: { thinking: undefined, speaking: undefined },
    started: new Map(),
    early: [],
  }
  const viscera = input.viscera
  const scannedNames: VisceralScan.Arity | undefined =
    viscera === undefined ? undefined : new Map([...viscera.arity, [Visceral.RESULT, 1]])
  const scanners: Record<Channel, VisceralScan.Scanner> | undefined =
    scannedNames === undefined
      ? undefined
      : {
          thinking: VisceralScan.scanner(scannedNames, { strangers: true }),
          speaking: VisceralScan.scanner(scannedNames, { strangers: true }),
        }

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
      closedCall(channel, fed.call)
      if (fed.call.name !== Visceral.RESULT) return { visible, call: fed.call, rest }
      if (channel === "thinking" && !(adjacent && fed.visible.trim() === "")) visible += fed.call.source
      adjacent = false
    }
    if (scanners !== undefined) {
      const open = scanners[channel].open()
      if (channel === "speaking") viscera?.writing?.(open)
      openedCall(channel, open)
    }
    return { visible, call: undefined, rest: "" }
  }

  const unique = () => `${Date.now().toString(36)}${(state.handoffs++).toString(36)}`

  const retracted = (opening: Opening): LLMEvent =>
    LLMEvent.toolError({ id: opening.id, name: opening.name, message: UNFINISHED_CALL })

  const openedCall = (channel: Channel, open: VisceralScan.Open | undefined): void => {
    const current = state.opening[channel]
    if (current !== undefined && current.written === open?.name) return
    if (current !== undefined) state.early.push(retracted(current))
    state.opening[channel] = undefined
    const mapped = open === undefined ? undefined : viscera?.opens?.(open.name)
    if (open === undefined || mapped === undefined) return
    const opening = { id: visceralCallID(mapped.visceral, unique()), name: mapped.name, written: open.name }
    state.opening[channel] = opening
    state.early.push(LLMEvent.toolInputStart({ id: opening.id, name: mapped.name }))
  }

  const closedCall = (channel: Channel, call: VisceralScan.Call | undefined): void => {
    const opening = state.opening[channel]
    state.opening[channel] = undefined
    if (opening === undefined) return
    if (call !== undefined && call.name === opening.written) state.started.set(call, opening)
    else state.early.push(retracted(opening))
  }

  const earlyParts = (): LLMEvent[] => state.early.splice(0)

  const once = (call: VisceralScan.Call, channel: Channel): Effect.Effect<string> => {
    if (viscera?.confirms?.(call) === true) {
      if (state.awaitingConfirmation !== call.source) {
        state.awaitingConfirmation = call.source
        return Effect.succeed(Visceral.confirmation())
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
    if (
      (channel === "speaking" || viscera.handsOffThought?.(call) === true) &&
      !viscera.acknowledged(call) &&
      viscera.handsOff?.(call) === true
    ) {
      if (viscera.defers?.(call) === true) state.inline = { call, channel, rest, deferred: true }
      else state.handed = call
      return
    }
    const uninterrupted =
      (viscera.acknowledged(call) && viscera.confirms?.(call) !== true) ||
      (channel === "speaking" && viscera.awaited?.(call) === false) ||
      state.cuts >= (viscera.continues ? MAX_VISCERAL_CUTS : MAX_VISCERAL_RESTARTS) ||
      (!viscera.continues && state.answered.has(call.source))
    if (uninterrupted) state.inline = { call, channel, rest }
    else state.visceralCall = { call, channel }
  }
  const cut = () =>
    state.failedResume ||
    state.paceCut ||
    state.visceralCall !== undefined ||
    state.senseCut ||
    state.handed !== undefined
  let checkpoint = Infinity
  const reasoningTokens = () => Token.estimateFromChars(state.think.length)

  const textOf = (channel: Channel) => (channel === "thinking" ? state.think : state.answerText)

  const keep = (channel: Channel, sentence: string): void => {
    if (!Sentence.hasWords(sentence)) return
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
    for (const end of Sentence.ends(text, start)) {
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

  const emitReasoning = (generated: string, own = true): LLMEvent[] => emitReasoningPiece(generated, own)

  const withoutCopies = (held: string, generated: string): { text: string; held: string } => {
    let text = held + generated
    for (const segment of state.felt) text = text.split(segment).join("")
    const mark = text.lastIndexOf(Visceral.FELT_MARK)
    if (mark < 0) return { text, held: "" }
    const tail = text.slice(mark)
    return state.felt.some((segment) => segment.length > tail.length && segment.startsWith(tail))
      ? { text: text.slice(0, mark), held: tail }
      : { text, held: "" }
  }

  const uncopied = (generated: string): string => {
    if (state.felt.length === 0) return generated
    const cleaned = withoutCopies(state.copyHold, generated)
    state.copyHold = cleaned.held
    return cleaned.text
  }

  const uncopiedReply = (generated: string): string => {
    if (state.felt.length === 0) return generated
    const before = state.replyHold + generated
    const cleaned = withoutCopies(state.replyHold, generated)
    state.replyHold = cleaned.held
    const removed = cleaned.text.length + cleaned.held.length < before.length
    return removed && state.answerText.trim() === "" ? cleaned.text.replace(/^\s+/, "") : cleaned.text
  }

  const releaseReplyHold = (): LLMEvent[] => {
    const held = state.replyHold
    state.replyHold = ""
    return held === "" ? [] : answerPiece(held)
  }

  const releaseCopyHold = (): LLMEvent[] => {
    const held = state.copyHold
    state.copyHold = ""
    return held === "" ? [] : emitReasoningPiece(held, true, false)
  }

  const stillHeld = (echo: Visceral.Echo, text: string): string | undefined =>
    echo.kind === "open" ? text : echo.kind === "echo" && echo.rest.trim() === "" ? "" : undefined

  const afterOutcome = (channel: Channel, generated: string): string | undefined => {
    const held = state.outcomeHold
    if (held === undefined || held.channel !== channel) return generated
    const text = held.text + generated
    const echo = Visceral.echoOf(text, viscera?.words)
    const holding = stillHeld(echo, text)
    if (holding !== undefined) {
      state.outcomeHold = { channel, text: holding }
      return undefined
    }
    state.outcomeHold = undefined
    return (echo.kind === "echo" ? echo.rest : text.replace(/^[.,;:!?]+/, "")).replace(/^[ \t]+/, "")
  }

  const releaseOutcomeHold = (): LLMEvent[] => {
    const held = state.outcomeHold
    if (held === undefined) return []
    state.outcomeHold = undefined
    const text = held.text.replace(/^[ \t]+/, "")
    return held.channel === "thinking" ? emitReasoningPiece(text, true, false) : answerPiece(text)
  }

  const emitReasoningPiece = (raw: string, own: boolean, filtered = own): LLMEvent[] => {
    const copied = filtered ? uncopied(raw) : raw
    if (copied === "") return []
    const generated = own ? afterOutcome("thinking", copied) : copied
    if (generated === undefined || generated === "") return []
    const scanned = own && scanners !== undefined ? scan("thinking", generated) : undefined
    const text = scanned === undefined ? generated : scanned.visible + (scanned.call?.source ?? "")
    if (scanned?.call !== undefined) noted(scanned.call, "thinking", scanned.rest)
    if (text === "") return earlyParts()
    const out: LLMEvent[] = []
    if (!state.reasoningStarted) {
      out.push(LLMEvent.reasoningStart({ id: state.reasonID, providerMetadata: state.startMetadata }))
      state.reasoningStarted = true
    }
    state.think += text
    out.push(LLMEvent.reasoningDelta({ id: state.reasonID, text }), ...earlyParts())
    if (own) hear("thinking")
    else state.paceMark.thinking = state.think.length
    return out
  }

  const openText = (out: LLMEvent[]): void => {
    if (state.textOpen) return
    state.textID = `${TEXT_PREFIX}${state.textParts++}`
    out.push(LLMEvent.textStart({ id: state.textID }))
    state.textOpen = true
  }

  const endText = (out: LLMEvent[]): void => {
    if (!state.textOpen) return
    out.push(LLMEvent.textEnd({ id: state.textID }))
    state.textOpen = false
  }

  const speak = (out: LLMEvent[], text: string): void => {
    if (state.inAnswer) openText(out)
    out.push(LLMEvent.textDelta({ id: state.textID, text }))
  }

  const aside = (text: string, prefix = VISCERAL_PART_PREFIX): LLMEvent[] => {
    const id = `${prefix}${state.visceralParts++}`
    const out: LLMEvent[] = []
    if (prefix === VISCERAL_PART_PREFIX) endText(out)
    return [...out, LLMEvent.reasoningStart({ id }), LLMEvent.reasoningDelta({ id, text }), LLMEvent.reasoningEnd({ id })]
  }

  const thinks = (): boolean =>
    !state.inAnswer && !state.answering && !state.reasoningEnded && CloseThinking.thinkingEnabled(opening)

  const inject = (text: string, record: string | undefined = text): LLMEvent[] => {
    if (thinks()) {
      scanners?.thinking.settle()
      if (record !== undefined) state.thoughtRuns.push(record)
      return emitReasoning(text, false)
    }
    const out: LLMEvent[] = []
    beginAnswer(out)
    state.answerText += text
    state.paceMark.speaking = state.answerText.length
    scanners?.speaking.settle()
    if (record !== undefined) out.push(...aside(record))
    return out
  }

  const atEnd = (call: VisceralScan.Call, channel: Channel): void => {
    const handsOver =
      viscera !== undefined &&
      (channel === "speaking" || viscera.handsOffThought?.(call) === true) &&
      !viscera.acknowledged(call) &&
      viscera.handsOff?.(call) === true
    if (handsOver) state.deferred.push(call)
    else state.lateCalls.push({ call, channel })
  }

  const endThought = (): LLMEvent[] => [...releaseCopyHold(), ...finishThought()]

  const finishThought = (): LLMEvent[] => {
    const thought = scanners?.thinking.end()
    if (thought === undefined) return []
    if (thought.call !== undefined && thought.call.name !== Visceral.RESULT) atEnd(thought.call, "thinking")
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
    const clean = uncopiedReply(generated)
    return clean === "" ? [] : answerPiece(clean)
  }

  const answerPiece = (spoken: string): LLMEvent[] => {
    if (spoken === "") return []
    const released = state.outcomeHold?.channel === "thinking" ? releaseOutcomeHold() : []
    const generated = afterOutcome("speaking", spoken)
    if (generated === undefined || generated === "") return released
    state.prefillTail = ""
    const scanned = scanners === undefined ? undefined : scan("speaking", generated)
    const text = scanned === undefined ? generated : scanned.visible + (scanned.call?.source ?? "")
    const visible = scanned === undefined ? generated : scanned.visible
    if (scanned?.call !== undefined) noted(scanned.call, "speaking", scanned.rest)
    const out: LLMEvent[] = [...released]
    closeAside(out)
    beginAnswer(out)
    if (visible !== "") {
      speak(out, visible)
      state.shownEnd = visible.at(-1)!
    }
    out.push(...earlyParts())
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
      endText(out)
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
    if (scanners === undefined) return [...releaseLead(), ...releaseReplyHold()]
    const out: LLMEvent[] = [...releaseOutcomeHold(), ...releaseLead(), ...releaseReplyHold()]
    closeAside(out)
    for (const record of state.thoughtRuns.splice(0)) out.push(...aside(record, VISCERAL_THOUGHT_PREFIX))
    if (state.handed !== undefined) {
      state.deferred.push(state.handed)
      state.handed = undefined
    }
    if (state.visceralCall !== undefined) {
      atEnd(state.visceralCall.call, state.visceralCall.channel)
      state.visceralCall = undefined
    }
    if (state.inline !== undefined) {
      atEnd(state.inline.call, state.inline.channel)
      state.inline = undefined
    }
    out.push(...endThought())
    const ending = scanners.speaking.end()
    closedCall("speaking", ending.call)
    if (ending.call !== undefined && ending.call.name !== Visceral.RESULT) atEnd(ending.call, "speaking")
    if (ending.visible !== "") speak(out, ending.visible)
    out.push(...earlyParts())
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
    if (LLMEvent.is.reasoningDelta(event) || LLMEvent.is.textDelta(event)) state.phaseOutput++
    if (LLMEvent.is.reasoningDelta(event)) state.phaseStreamed.reasoningChars += event.text.length
    if (LLMEvent.is.textDelta(event)) state.phaseStreamed.textChars += event.text.length
    if (LLMEvent.is.reasoningDelta(event)) {
      state.serverSplits = true
      if (state.answerAlone && state.inAnswer) return []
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

  const resumesAfter = (call: VisceralScan.Call, result: string): boolean => {
    if (viscera === undefined || !Visceral.failedOutcome(result, viscera.words) || state.stop) return false
    if (state.cuts >= (viscera.continues ? MAX_VISCERAL_CUTS : MAX_VISCERAL_RESTARTS)) return false
    if (state.failedShown.has(call.source)) return false
    state.failedShown.add(call.source)
    return true
  }

  const runLate = (): Effect.Effect<LLMEvent[]> =>
    Effect.gen(function* () {
      const out: LLMEvent[] = []
      if (viscera === undefined) return out
      while (state.lateCalls.length > 0) {
        const late = state.lateCalls.shift()!
        const result = yield* once(late.call, late.channel)
        if (!state.failedResume && resumesAfter(late.call, result)) {
          out.push(...inject(`${result} `, late.call.source + result))
          state.failedResume = true
        } else out.push(...aside(late.call.source + result))
      }
      return out
    })

  const afterRemoved = (rest: string): string =>
    state.shownEnd === "" || /\s/.test(state.shownEnd) ? rest.replace(/^[ \t]+/, "") : rest

  const settleInline = (events: LLMEvent[]): Effect.Effect<LLMEvent[]> =>
    Effect.gen(function* () {
      const out = [...events]
      while (state.inline !== undefined && viscera !== undefined) {
        const { call, channel, rest, deferred } = state.inline
        state.inline = undefined
        if (deferred === true) {
          state.deferred.push(call)
          answeredJust[channel] = true
          if (rest !== "" && !cut()) out.push(...(channel === "thinking" ? reason(rest) : answer(afterRemoved(rest))))
          continue
        }
        const result = yield* once(call, channel)
        if (resumesAfter(call, result)) {
          out.push(...inject(`${result} `, call.source + result))
          answeredJust[channel] = true
          state.failedResume = true
          continue
        }
        const echo = Visceral.echoOf(rest, viscera?.words)
        const holding = stillHeld(echo, rest)
        if (holding !== undefined) {
          out.push(...inject(`${result} `, call.source + result))
          answeredJust[channel] = true
          if (!cut()) state.outcomeHold = { channel, text: holding }
          continue
        }
        const after = echo.kind === "echo" ? echo.rest : rest.replace(/^[.,;:!?]+/, "")
        const shown = after === "" || /^\s/.test(after) ? result : `${result} `
        out.push(...inject(shown, call.source + result))
        answeredJust[channel] = true
        if (after !== "" && !cut()) out.push(...(channel === "thinking" ? reason(after) : answer(afterRemoved(after))))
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
    const speaks = before.some((event) => LLMEvent.is.textDelta(event))
    const unopened = speaks && !state.inAnswer
    if (speaks) beginAnswer(out)
    if (unopened) openText(out)
    out.push(...before)
    if (state.reasoningStarted && !state.reasoningEnded) {
      out.push(LLMEvent.reasoningEnd({ id: state.reasonID }))
      state.reasoningEnded = true
    }
    endText(out)
    const handsOver = state.deferred.length > 0 && state.trailing.length === 0
    if (handsOver) {
      state.trailing.push(...handedCalls(state.deferred.splice(0)))
      state.finish = "tool-calls"
    }
    out.push(...state.trailing.splice(0))
    closedCall("thinking", undefined)
    closedCall("speaking", undefined)
    out.push(...earlyParts(), ...[...state.started.values()].map(retracted))
    state.started.clear()
    closePhaseOutput()
    const usage = aggregateUsage(state.reportedUsage, state.unreportedPhases, state.unreportedOutput)
    if (state.phaseTerminals.length === 0) {
      out.push(LLMEvent.stepFinish({ index: 0, reason: state.finish, usage }))
    } else {
      for (const terminal of state.phaseTerminals) {
        out.push(
          LLMEvent.is.stepFinish(terminal)
            ? LLMEvent.stepFinish({
                index: terminal.index,
                reason: handsOver ? "tool-calls" : terminal.reason,
                usage,
                providerMetadata: terminal.providerMetadata,
              })
            : LLMEvent.finish({
                reason: handsOver ? "tool-calls" : terminal.reason,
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

  const closePhaseOutput = (): void => {
    if (state.phaseUsage === undefined) {
      state.unreportedOutput.reasoningChars += state.phaseStreamed.reasoningChars
      state.unreportedOutput.textChars += state.phaseStreamed.textChars
    }
    state.phaseStreamed = { reasoningChars: 0, textChars: 0 }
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
      ? CloseThinking.resumingAnswer(opening, state.answerAlone ? undefined : state.think, state.answerText + state.prefillTail)
      : CloseThinking.resumingThought(opening, state.think)

  const runPhase = (phase: Phase, resume = false): Stream.Stream<LLMEvent, E, R> => {
    checkpoint = phase === "opening" ? input.budget * NUDGE_RATIO : phase === "continue" ? input.budget : Infinity
    closePhaseOutput()
    state.checkpointHit = false
    state.phaseUsage = undefined
    state.phaseTerminals = []
    state.phaseOutput = 0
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
            if (resume && state.inAnswer && !state.answerAlone && state.phaseOutput === 0 && !state.done) {
              state.answerAlone = true
              state.unreportedPhases++
              return runPhase(phase, true)
            }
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
    const out: LLMEvent[] = releaseCopyHold()
    scanners?.thinking.settle()
    const separator = state.think.endsWith("\n") ? "" : "\n"
    if (state.reasoningStarted && !state.reasoningEnded) {
      if (separator !== "") out.push(LLMEvent.reasoningDelta({ id: state.reasonID, text: separator }))
      out.push(LLMEvent.reasoningEnd({ id: state.reasonID }))
    }
    const id = `${FELT_PREFIX}${state.feltParts++}`
    out.push(LLMEvent.reasoningStart({ id }), LLMEvent.reasoningDelta({ id, text: notice }), LLMEvent.reasoningEnd({ id }))
    state.whispered.push(notice)
    for (const segment of notice.match(FELT_SEGMENT) ?? []) if (!state.felt.includes(segment)) state.felt.push(segment)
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
      const sensed = yield* viscera.feel
      for (const item of sensed)
        if (OwnVoice.is(item.source))
          for (const words of ownWords(item.text)) if (!state.felt.includes(words)) state.felt.push(words)
      const notice = Visceral.feltNotice(sensed)
      return notice === "" ? [] : feltThought(notice)
    })

  const react = (phase: Phase): Stream.Stream<LLMEvent, E, R> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const out: LLMEvent[] = []
        const pending = state.visceralCall
        state.visceralCall = undefined
        if (state.failedResume) state.cuts++
        state.failedResume = false
        closeAside(out)
        if (pending !== undefined && viscera !== undefined) {
          state.cuts++
          const result = yield* once(pending.call, pending.channel)
          out.push(...inject(`${result} `, pending.call.source + result))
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
    closedCall(channel, ended.call)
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
      if (ended.call === undefined && written !== "") speak(out, written)
    }
    out.push(...earlyParts())
    if (ended.call === undefined || ended.call.name === Visceral.RESULT) return out
    const handsOver =
      (channel === "speaking" || viscera.handsOffThought?.(ended.call) === true) && viscera.handsOff?.(ended.call) === true
    if (handsOver && viscera.defers?.(ended.call) === true) state.deferred.push(ended.call)
    else if (awaited && handsOver) state.handed = ended.call
    else if (awaited) state.visceralCall = { call: ended.call, channel }
    else state.lateCalls.push({ call: ended.call, channel })
    return out
  }

  const decide = (phase: Phase): Stream.Stream<LLMEvent, E, R> => {
    if (state.handed !== undefined) return handOff()
    if (state.visceralCall !== undefined || state.senseCut || state.failedResume) return react(phase)
    if (state.paceCut && !state.stop && !state.done && !state.checkpointHit) return repace(phase)
    const closing = closingCall()
    if (closing !== undefined && state.visceralCall !== undefined) return prepend(closing, react(phase))
    if (state.lateCalls.length > 0 && !state.stop && !state.done && !state.checkpointHit)
      return prepend(
        closing ?? [],
        Stream.unwrap(runLate().pipe(Effect.map((late) => prepend(late, state.failedResume ? react(phase) : settle(phase))))),
      )
    if (closing !== undefined) return prepend(closing, settle(phase))
    return settle(phase)
  }

  const handedCalls = (calls: readonly VisceralScan.Call[]): LLMEvent[] => {
    const natives = calls.map((call) => {
      const native = viscera?.native?.(call)
      const opening = state.started.get(call)
      state.started.delete(call)
      const early = opening !== undefined && native !== undefined && opening.name === native.name ? opening : undefined
      return { call, native, early, dropped: early === undefined ? opening : undefined }
    })
    const rest = natives.filter((entry) => entry.native === undefined).map((entry) => entry.call)
    return [
      ...natives.flatMap(({ dropped }) => (dropped === undefined ? [] : [retracted(dropped)])),
      ...natives.flatMap(({ call, native, early }) =>
        native === undefined
          ? []
          : [
              LLMEvent.toolCall({
                id: early?.id ?? visceralCallID(native.visceral ?? call.name, unique()),
                name: native.name,
                input: native.input,
                providerMetadata: VisceralTools.writtenMetadata(call.source),
              }),
            ],
      ),
      ...(rest.length === 0
        ? []
        : [
            LLMEvent.toolCall({
              id: `${Visceral.TOOL}_${unique()}`,
              name: Visceral.TOOL,
              input: { written: rest.map((call) => call.source).join(" ") },
            }),
          ]),
    ]
  }

  const handOff = (): Stream.Stream<LLMEvent, E, R> => {
    const call = state.handed!
    state.handed = undefined
    state.paceCut = false
    state.carry = ""
    state.visceralCall = undefined
    settlePhase()
    state.finish = "tool-calls"
    state.phaseTerminals = []
    state.trailing.push(...handedCalls([...state.deferred.splice(0), call]))
    return finalize()
  }

  const endsWithoutActing = (): boolean =>
    viscera?.mustAct === true &&
    scanners !== undefined &&
    !state.prodded &&
    state.finish === "stop" &&
    !state.stop &&
    !state.done &&
    !state.checkpointHit &&
    state.handed === undefined &&
    state.deferred.length === 0 &&
    state.trailing.length === 0

  const settle = (phase: Phase): Stream.Stream<LLMEvent, E, R> => {
    state.paceCut = false
    const carried = state.checkpointHit ? [] : heldAsAnswer()
    state.carry = ""
    settlePhase()
    if (endsWithoutActing()) {
      state.prodded = true
      state.unreportedPhases++
      const opened = answerPiece(ACT_PREFILL)
      state.prefillTail = VisceralScan.MARK
      return prepend([...carried, ...opened], runPhase(phase, true))
    }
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
