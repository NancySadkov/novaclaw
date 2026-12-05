export * as AffectCodec from "./codec"

import { AffectSensitivity } from "./sensitivity"
import { AffectCatalog, type Emotion } from "./catalog"

export const TEMPLATE = "I feel %LEVEL% %FEELING%%ABOUT%... %URGE%"
export const PULSE = "I still feel %LEVEL% %FEELING%..."
export const PULSES = [PULSE, "My %FEELING% is still %LEVEL%...", "I feel the %FEELING% again, %LEVEL%...", "Still this %LEVEL% %FEELING% in me..."] as const
export const CONTINUE = " I"
export const VARIABLES = [
  "%E%",
  "%LEVEL%",
  "%LEVEL_CAP%",
  "%EMOTION%",
  "%FEELING%",
  "%FEELING_CAP%",
  "%SUBJECT%",
  "%ABOUT%",
  "%SOURCE%",
  "%ELAPSED%",
  "%COUNT%",
  "%URGE%",
] as const

export interface Event {
  readonly emotion: Emotion
  readonly intensity: number
  readonly subjects: readonly string[]
  readonly source: string
  readonly elapsedSeconds: number
  readonly count: number
  readonly first: boolean
  readonly template?: string
  readonly pulse?: string
  readonly reflex?: string
  readonly budget?: number
  readonly grade?: string
}

export interface Codec {
  readonly id: string
  readonly encode: (event: Event) => string
}

const capital = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1)

export const elapsedOf = (seconds: number): string => {
  const value = Math.max(0, seconds)
  if (value < 90) return `${Math.round(value)} seconds`
  if (value < 5_400) return `${Math.round(value / 60)} minutes`
  if (value < 129_600) return `${Math.round(value / 3_600)} hours`
  if (value < 63_072_000) return `${Math.round(value / 86_400)} days`
  return `${Math.round(value / 31_536_000)} years`
}

const listed = (subjects: readonly string[]) =>
  subjects.length <= 1 ? (subjects[0] ?? "") : `${subjects.slice(0, -1).join(", ")} and ${subjects.at(-1)}`

export const render = (template: string, event: Event): string => {
  const level = event.grade ?? AffectSensitivity.gradeOf(event.intensity, AffectSensitivity.DEFAULT)
  const subject = listed(event.subjects)
  const values: Record<string, string> = {
    "%E%": event.intensity.toFixed(2),
    "%LEVEL%": level,
    "%LEVEL_CAP%": capital(level),
    "%EMOTION%": event.emotion.name,
    "%FEELING%": event.emotion.feeling,
    "%FEELING_CAP%": capital(event.emotion.feeling),
    "%SUBJECT%": subject,
    "%ABOUT%": subject === "" ? "" : ` ${event.emotion.about} ${subject}`,
    "%SOURCE%": event.source,
    "%ELAPSED%": elapsedOf(event.elapsedSeconds),
    "%COUNT%": String(event.count),
    "%URGE%": event.emotion.urge,
  }
  return template
    .replace(/%[A-Z_]+%/g, (name) => values[name] ?? name)
    .replace(/\s+/g, " ")
    .replace(/\s+([.,!?])/g, "$1")
    .trim()
}

const MARKS = /[*~]/g

export const MAX_EXTRA_PULSES = 12

const sentencesOf = (text: string): string[] =>
  text
    .split(/(?<=[.!?\u2026])\s+/)
    .map((piece) => piece.trim())
    .filter((piece) => piece !== "")

const closed = (said: string) => (/(^|\s)I$/.test(said) ? said : `${said}${CONTINUE}`)

export const text: Codec = {
  id: "text",
  encode: (event) => {
    const chosen = event.first ? (event.template ?? TEMPLATE) : (event.pulse ?? PULSES[event.count % PULSES.length]!)
    const body = render(chosen, event).replace(MARKS, "")
    const together = event.subjects.length > 1 && event.first ? "They all pull at me at once, and I have to decide which needs me first." : ""
    const reflex = event.reflex === undefined || event.reflex.trim() === "" ? "" : event.reflex.trim()
    const pieces = [...sentencesOf(body), together, reflex].filter((piece) => piece !== "")
    if (event.budget === undefined) return closed(pieces.join(" "))
    const budget = Math.max(1, Math.round(event.budget))
    const fits = (taken: readonly string[]) => costOf(closed(taken.join(" "))) <= budget
    const taken = pieces.slice(0, 1)
    for (const piece of pieces.slice(1)) {
      if (!fits([...taken, piece])) break
      taken.push(piece)
    }
    if (taken.length === pieces.length)
      for (let extra = 1; extra <= MAX_EXTRA_PULSES; extra++) {
        const pulse = render(PULSES[(event.count + extra) % PULSES.length]!, event).replace(MARKS, "")
        if (!fits([...taken, pulse])) break
        taken.push(pulse)
      }
    return closed(taken.join(" "))
  },
}

export const caps: Codec = {
  id: "caps",
  encode: (event) => text.encode(event).toUpperCase(),
}

export const CODECS: ReadonlyMap<string, Codec> = new Map([
  [text.id, text],
  [caps.id, caps],
])

export const codecOf = (id: string | undefined): Codec => CODECS.get(id ?? "") ?? text

export const costOf = (encoded: string): number => Math.max(1, Math.ceil(encoded.length / 4))
