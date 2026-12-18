export * as FeltTime from "./felt-time"

import { DateTime } from "effect"
import type { SessionMessage } from "../message"

export const SOURCE = "clock"
export const DEFAULT_WAKE_MINUTES = 5

export interface Settings {
  readonly afterTools: boolean
  readonly wake: boolean
  readonly wakeMinutes: number
  readonly wakeClock: boolean
  readonly newDay: boolean
}

export interface Officer {
  readonly toolClock?: boolean | undefined
  readonly wakeFeeling?: boolean | undefined
  readonly wakeMinutes?: number | undefined
  readonly wakeClock?: boolean | undefined
  readonly newDayFeeling?: boolean | undefined
}

export const settingsOf = (officer: Officer | undefined): Settings => ({
  afterTools: officer?.toolClock !== false,
  wake: officer?.wakeFeeling !== false,
  wakeMinutes:
    officer?.wakeMinutes !== undefined && Number.isFinite(officer.wakeMinutes) && officer.wakeMinutes >= 1
      ? officer.wakeMinutes
      : DEFAULT_WAKE_MINUTES,
  wakeClock: officer?.wakeClock !== false,
  newDay: officer?.newDayFeeling === true,
})

const CLOCK_LEADS = ["It is", "Now is", "The clock says", "Time check:"] as const
const WAKE_LEADS = ["Woke after", "Slept for", "Back after"] as const
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const

const seeded = (seed: string, size: number): number => {
  let hash = 2166136261
  for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  return (hash >>> 0) % size
}

const two = (value: number) => String(value).padStart(2, "0")

export const clockTime = (atMillis: number): string => {
  const at = new Date(atMillis)
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`
}

export const day = (atMillis: number): string => {
  const at = new Date(atMillis)
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
}

export const stamp = (atMillis: number): string => `${day(atMillis)}T${clockTime(atMillis)}`

const weekday = (atMillis: number): string => WEEKDAYS[new Date(atMillis).getDay()]!

export const line = (atMillis: number, seed: string): string =>
  `${CLOCK_LEADS[seeded(seed, CLOCK_LEADS.length)]} ${clockTime(atMillis)}.`

const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"}`

export const span = (milliseconds: number): string => {
  const minutes = Math.max(1, Math.round(milliseconds / 60_000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const rest = minutes % 60
  if (days > 0) return hours > 0 ? `${plural(days, "day")} ${plural(hours, "hour")}` : plural(days, "day")
  if (hours > 0) return rest > 0 ? `${plural(hours, "hour")} ${plural(rest, "minute")}` : plural(hours, "hour")
  return plural(rest, "minute")
}

export const woke = (sleptMillis: number, nowMillis: number, seed: string, withClock: boolean, newDay: boolean): string => {
  const slept = `${WAKE_LEADS[seeded(seed, WAKE_LEADS.length)]} ${span(sleptMillis)}.`
  if (!withClock) return slept
  return newDay
    ? `${slept} It is ${weekday(nowMillis)} ${stamp(nowMillis)}.`
    : `${slept} It is ${clockTime(nowMillis)}.`
}

export const dawn = (nowMillis: number): string => `A new day: ${weekday(nowMillis)} ${day(nowMillis)}.`

export const awake = (nowMillis: number): string => `It is ${weekday(nowMillis)} ${stamp(nowMillis)}.`

const toolsFinished = (message: SessionMessage.Assistant): { readonly at: number; readonly id: string } | undefined =>
  message.content.reduce<{ readonly at: number; readonly id: string } | undefined>((latest, part) => {
    if (part.type !== "tool" || part.time.completed === undefined) return latest
    if (part.state.status !== "completed" && part.state.status !== "error") return latest
    const at = DateTime.toEpochMillis(part.time.completed)
    return latest === undefined || at >= latest.at ? { at, id: part.id } : latest
  }, undefined)

const lastActive = (message: SessionMessage.Assistant): number =>
  Math.max(
    DateTime.toEpochMillis(message.time.completed ?? message.time.created),
    toolsFinished(message)?.at ?? Number.NEGATIVE_INFINITY,
  )

export const sensed = (
  context: readonly SessionMessage.Message[],
  nowMillis: number,
  settings: Settings,
  isFelt: (messageID: string) => boolean,
): readonly { readonly source: string; readonly text: string }[] => {
  let previous: SessionMessage.Assistant | undefined
  let heard = false
  for (let index = context.length - 1; index >= 0; index--) {
    const message = context[index]!
    if (message.type === "assistant") {
      previous = message
      break
    }
    if (message.type === "synthetic" && isFelt(message.id)) return []
    if (message.type === "user") heard = true
    if (message.type === "compaction") {
      if (!settings.afterTools) return []
      const finished = DateTime.toEpochMillis(message.time.completed ?? message.time.created)
      return [{ source: SOURCE, text: line(finished, message.id) }]
    }
  }
  if (previous === undefined)
    return settings.wake && settings.wakeClock && heard ? [{ source: SOURCE, text: awake(nowMillis) }] : []
  const active = lastActive(previous)
  const crossedDay = day(active) !== day(nowMillis)
  const slept = nowMillis - active
  if (settings.wake && slept >= settings.wakeMinutes * 60_000)
    return [{ source: SOURCE, text: woke(slept, nowMillis, previous.id, settings.wakeClock, crossedDay) }]
  const felt: { readonly source: string; readonly text: string }[] = []
  if (settings.newDay && crossedDay) felt.push({ source: SOURCE, text: dawn(nowMillis) })
  const finished = settings.afterTools && !heard ? toolsFinished(previous) : undefined
  if (finished !== undefined) felt.push({ source: SOURCE, text: line(finished.at, finished.id) })
  return felt
}

export const PROMPT_TITLE = "# Senses"

export const prompt = (settings: Settings): string => {
  const senses = [
    ...(settings.afterTools ? ['the time each tool call or compaction finished, as in "It is 11:37:50."'] : []),
    ...(settings.wake && settings.wakeClock
      ? ['the date and time when a chat begins, as in "It is Wednesday 2026-12-16T09:14:02."']
      : []),
    ...(settings.wake
      ? [
          settings.wakeClock
            ? 'how long you slept since your last step, as in "Woke after 47 minutes. It is 11:49:03." (with the date when a day has passed)'
            : 'how long you slept since your last step, as in "Woke after 47 minutes."',
        ]
      : []),
    ...(settings.newDay ? ['a new day, as in "A new day: Wednesday 2026-12-16."'] : []),
    "and notes from NovaClaw about your work",
  ]
  return [
    PROMPT_TITLE,
    `You sense things by yourself; nobody sends them, so they are never messages to answer. They arrive between your steps as feel: ${senses.join("; ")}. ` +
      "That clock is real: trust it over your guess of how much time has passed. feel is never yours to call.",
  ].join("\n")
}
