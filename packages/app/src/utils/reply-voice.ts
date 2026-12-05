import { createSignal, type Accessor } from "solid-js"
import * as Timestamp from "@novaclaw/schema/time"
import { Emotion } from "@novaclaw/core/emotion"
import { Sentence } from "@novaclaw/core/sentence"
import { isAsidePart } from "@novaclaw/core/session/notice"
import { stripAutomatedEcho } from "@novaclaw/core/session/steer-provenance"
import { EXIT_PART, answerText, exitOutcome } from "@novaclaw/session-ui/v2/answer-text"

export interface SpokenCandidate {
  readonly id: string
  readonly type: string
}

interface AssistantReply extends SpokenCandidate {
  readonly content?: readonly { readonly type: string; readonly id?: string; readonly text?: string }[]
  readonly acceptedExit?: { readonly result: string }
  readonly emotion?: string
  readonly emotions?: readonly Emotion.SentenceEmotion[]
  readonly time?: { readonly created?: unknown; readonly completed?: unknown }
}

export const replyText = (message: AssistantReply): string => answerText(message)

export const writtenAt = (message: { readonly time?: { readonly created?: unknown } }): number =>
  Timestamp.toEpochMillis(message.time?.created) ?? 0

export interface SpeechChunk {
  readonly id: string
  readonly text: string
  readonly part?: number
  readonly end?: number
}

export type SpeechCursor = Map<string, number>

export function writtenSoFar(text: string, from: number): number {
  return Sentence.ends(text, from).at(-1) ?? from
}

export function newSpeech(
  messages: readonly SpokenCandidate[],
  since: number,
  cursor: SpeechCursor,
): readonly SpeechChunk[] {
  const chunks: SpeechChunk[] = []
  for (const candidate of messages) {
    const message = candidate as AssistantReply
    if (message.type !== "assistant" || writtenAt(message) < since) continue
    const say = (text: string, part?: number, from = 0) => {
      const spoken = Sentence.split(text)
      if (part !== undefined && spoken.length === 0) {
        chunks.push({ id: message.id, text: "", part, end: from + text.length })
        return
      }
      let pointer = 0
      spoken.forEach((sentence, index) => {
        const at = text.indexOf(sentence, pointer)
        pointer = at < 0 ? pointer : at + sentence.length
        const end = index === spoken.length - 1 ? from + text.length : from + pointer
        chunks.push({ id: message.id, text: sentence, ...(part === undefined ? {} : { part, end }) })
      })
    }
    const parts = message.content ?? []
    const finished = message.time?.completed !== undefined
    for (const [index, part] of parts.entries()) {
      if (part.type !== "text" || typeof part.text !== "string") continue
      const written = stripAutomatedEcho(part.text)
      const key = `${message.id}:${index}`
      const from = Math.min(cursor.get(key) ?? 0, written.length)
      const movedOn = parts.slice(index + 1).some((later) => !isAsidePart(later))
      const end = finished || movedOn ? written.length : writtenSoFar(written, from)
      if (end > from) {
        cursor.set(key, end)
        say(written.slice(from, end), index, from)
      }
      if (Sentence.hasWords(written.slice(end))) break
    }
    const exitKey = `${message.id}:exit`
    const outcome = finished && !cursor.has(exitKey) ? exitOutcome(message) : undefined
    if (outcome !== undefined) {
      cursor.set(exitKey, 1)
      say(outcome, EXIT_PART)
    }
  }
  return chunks
}

export function emotionFor(
  messages: readonly SpokenCandidate[],
  messageID: string,
  sentence: string,
): string | undefined {
  let latest: string | undefined
  for (const candidate of messages) {
    const message = candidate as AssistantReply
    if (message.type !== "assistant") continue
    if (message.id === messageID) return Emotion.emotionOfSentence(message.emotions, sentence) ?? message.emotion ?? latest
    if (message.emotion) latest = message.emotion
  }
  return latest
}

export const currentEmotion = (messages: readonly SpokenCandidate[]): string | undefined => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index] as AssistantReply
    if (message.type === "assistant" && message.emotion) return message.emotion
  }
  return undefined
}

export const emotionMark = (messages: readonly SpokenCandidate[]): string | undefined => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index] as AssistantReply
    if (message.type === "assistant" && message.emotion) return message.id
  }
  return undefined
}

export const mayVoice = (input: {
  readonly voice: boolean
  readonly always: boolean
  readonly tabOpen: boolean
  readonly windowOnScreen: boolean
}): boolean => input.voice && (input.always || (input.tabOpen && input.windowOnScreen))

export interface Shown {
  readonly text: string
  readonly pending: boolean
}

export function shownText(text: string, delivered: number | undefined): Shown {
  if (delivered === undefined || delivered >= text.length) return { text, pending: false }
  return { text: text.slice(0, delivered), pending: true }
}

export interface Playback {
  readonly stop: () => void
  readonly audible: Promise<void>
  readonly ended: Promise<void>
}

export type PlayAudio = (audio: Blob) => Playback

const SILENCE_LEVEL = 0.02

export const firstSoundAt = (channels: readonly Float32Array[], sampleRate: number): number => {
  const length = channels[0]?.length ?? 0
  for (let index = 0; index < length; index++)
    for (const channel of channels) if (Math.abs(channel[index] ?? 0) > SILENCE_LEVEL) return index / sampleRate
  return 0
}

const leadingSilence = async (audio: Blob): Promise<number | undefined> => {
  const Context = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (Context === undefined) return undefined
  const context = new Context()
  try {
    const decoded = await context.decodeAudioData(await audio.arrayBuffer())
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index))
    return firstSoundAt(channels, decoded.sampleRate)
  } catch {
    return undefined
  } finally {
    void context.close().catch(() => undefined)
  }
}

export const playBlob: PlayAudio = (audio) => {
  const url = URL.createObjectURL(audio)
  const element = new Audio(url)
  let finish: () => void = () => undefined
  let refuse: (reason: Error) => void = () => undefined
  let heard: () => void = () => undefined
  const ended = new Promise<void>((resolve, reject) => {
    finish = resolve
    refuse = reject
  })
  const audible = new Promise<void>((resolve) => {
    heard = resolve
  })
  const release = () => {
    URL.revokeObjectURL(url)
    heard()
    finish()
  }
  const failed = (cause: unknown) => {
    URL.revokeObjectURL(url)
    heard()
    const detail = cause instanceof Error ? cause.message : (element.error?.message ?? "")
    refuse(new Error(detail ? `This device could not play the speech: ${detail}` : "This device could not play the speech."))
  }
  const silence = leadingSilence(audio)
  element.addEventListener(
    "playing",
    () =>
      void silence.then((seconds) => {
        const remainingMs = Math.max(0, ((seconds ?? 0) - element.currentTime) * 1_000)
        setTimeout(heard, remainingMs)
      }),
    { once: true },
  )
  element.addEventListener("ended", release, { once: true })
  element.addEventListener("error", () => failed(undefined), { once: true })
  void element.play().catch(failed)
  return {
    stop: () => {
      element.pause()
      release()
    },
    audible,
    ended,
  }
}

export interface SpeechRequest {
  readonly text: string
  readonly voice?: string
  readonly style?: string
  readonly emotion?: string
}

export interface Delivery {
  readonly voice?: string
  readonly style?: string
  readonly emotion?: () => string | undefined
  readonly group?: string
  readonly started?: () => void
  readonly dropped?: () => void
}

export interface ReplyVoice {
  readonly speaking: Accessor<string | undefined>
  readonly speakingGroup: () => string | undefined
  readonly busyGroups: () => ReadonlySet<string>
  readonly enqueue: (messageID: string, text: string, delivery?: Delivery) => Promise<void>
  readonly say: (messageID: string, text: string, delivery?: Delivery) => Promise<void>
  readonly toggle: (messageID: string, text: string, delivery?: Delivery) => void
  readonly stop: (group?: string) => void
}

interface Spoken {
  readonly id: string
  readonly text: string
  readonly delivery: Delivery
  readonly abort: AbortController
  readonly settle: () => void
  audio?: Promise<Blob>
  playback?: Playback
}

export function createReplyVoice(options: {
  readonly speak: (request: SpeechRequest, signal: AbortSignal) => Promise<Blob>
  readonly play?: PlayAudio
  readonly onError?: (error: unknown) => void
}): ReplyVoice {
  const play = options.play ?? playBlob
  const [speaking, setSpeaking] = createSignal<string | undefined>()
  let waiting: Spoken[] = []
  let current: Spoken | undefined

  const audioOf = (item: Spoken): Promise<Blob> => {
    if (item.text.trim() === "") item.audio = Promise.resolve(new Blob())
    if (item.audio === undefined) {
      const emotion = item.delivery.emotion?.()
      item.audio = options.speak(
        {
          text: item.text,
          ...(item.delivery.voice ? { voice: item.delivery.voice } : {}),
          ...(item.delivery.style ? { style: item.delivery.style } : {}),
          ...(emotion ? { emotion } : {}),
        },
        item.abort.signal,
      )
      preparing++
      const prepared = () => {
        preparing--
        prepareAhead()
      }
      item.audio.then(prepared, prepared)
    }
    return item.audio
  }

  const PREPARED_AHEAD = 3
  let preparing = 0
  const prepareAhead = () => {
    if (preparing > 0) return
    const upcoming = waiting.slice(0, PREPARED_AHEAD).find((item) => item.audio === undefined)
    if (upcoming !== undefined) void audioOf(upcoming)
  }

  const next = async (): Promise<void> => {
    if (current !== undefined) return
    const item = waiting.shift()
    if (item === undefined) {
      setSpeaking(undefined)
      return
    }
    current = item
    setSpeaking(item.id)
    try {
      const audio = await audioOf(item)
      if (current !== item) return
      if (item.text.trim() === "") {
        item.delivery.started?.()
        return
      }
      item.playback = play(audio)
      void item.playback.audible.then(() => {
        if (current === item) item.delivery.started?.()
      })
      await item.playback.ended
    } catch (error) {
      if (current === item) {
        item.delivery.dropped?.()
        options.onError?.(error)
      }
    } finally {
      item.settle()
      if (current === item) {
        current = undefined
        prepareAhead()
        void next()
      }
    }
  }

  const stop = (group?: string) => {
    const mine = (item: Spoken) => group === undefined || item.delivery.group === group
    const dropped = [current, ...waiting].filter((item): item is Spoken => item !== undefined && mine(item))
    if (dropped.length === 0) return
    const stoppedCurrent = current !== undefined && mine(current)
    waiting = waiting.filter((item) => !mine(item))
    if (stoppedCurrent) current = undefined
    for (const item of dropped) {
      item.abort.abort()
      item.playback?.stop()
      item.delivery.dropped?.()
      item.settle()
    }
    if (stoppedCurrent) void next()
  }

  const enqueue = (messageID: string, text: string, delivery: Delivery = {}) =>
    new Promise<void>((settle) => {
      waiting.push({ id: messageID, text, delivery, abort: new AbortController(), settle })
      if (current === undefined) void next()
      else prepareAhead()
    })

  const say = (messageID: string, text: string, delivery: Delivery = {}) => {
    stop()
    return enqueue(messageID, text, delivery)
  }

  return {
    speaking,
    speakingGroup: () => current?.delivery.group,
    busyGroups: () =>
      new Set(
        [current, ...waiting].flatMap((item) => (item?.delivery.group === undefined ? [] : [item.delivery.group])),
      ),
    enqueue,
    say,
    toggle: (messageID, text, delivery = {}) => {
      if (current?.id === messageID) stop()
      else void say(messageID, text, delivery)
    },
    stop,
  }
}
