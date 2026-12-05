import * as DiaryWords from "../diary/words"

export const KINDS = ["timer", "alarm", "schedule"] as const
export type Kind = (typeof KINDS)[number]

export const REPEATS = ["once", "daily", "weekly", "monthly", "quarterly", "yearly"] as const
export type Repeat = (typeof REPEATS)[number]

export const MAX_TIMER_SECONDS = 366 * 86_400
export const MAX_DESCRIPTION_CHARS = 300
export const DAY_MS = 86_400_000

const PERIOD: Record<Exclude<Repeat, "once">, string> = {
  daily: "day",
  weekly: "week",
  monthly: "month",
  quarterly: "quarter",
  yearly: "year",
}

export const periodOf = (repeat: Repeat): string | undefined => (repeat === "once" ? undefined : PERIOD[repeat])

export const repeatOf = (written: string): Repeat | undefined => {
  const word = written.trim().toLowerCase()
  return (REPEATS as readonly string[]).includes(word) ? (word as Repeat) : undefined
}

export const descriptionOf = (written: string): string | undefined => {
  const flat = written.replace(/\s+/g, " ").trim()
  if (flat === "") return undefined
  return flat.length > MAX_DESCRIPTION_CHARS ? `${flat.slice(0, MAX_DESCRIPTION_CHARS)}…` : flat
}

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 }

export const secondsOf = (written: string): number | undefined => {
  const match = /^(\d+)\s*([smhd])?$/i.exec(written.trim())
  if (match === null) return undefined
  const seconds = Number(match[1]) * UNIT_SECONDS[(match[2] ?? "s").toLowerCase()]!
  return seconds >= 1 && seconds <= MAX_TIMER_SECONDS ? seconds : undefined
}

export interface ClockTime {
  readonly hour: number
  readonly minute: number
  readonly second: number
}

export const clockOf = (written: string): ClockTime | undefined => {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(written.trim())
  if (match === null) return undefined
  const [hour, minute, second] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)]
  if (hour > 23 || minute > 59 || second > 59) return undefined
  return { hour, minute, second }
}

export const dateTimeOf = (written: string): number | undefined => {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}:\d{2}(?::\d{2})?))?$/.exec(written.trim())
  if (match === null) return undefined
  const day = DiaryWords.dayOf(`${match[1]}-${match[2]}-${match[3]}`)
  if (day === undefined) return undefined
  const time = match[4] === undefined ? { hour: 0, minute: 0, second: 0 } : clockOf(match[4])
  if (time === undefined) return undefined
  const [year, month, date] = day.split("-").map(Number) as [number, number, number]
  return new Date(year, month - 1, date, time.hour, time.minute, time.second).getTime()
}

export const atClock = (base: number, time: ClockTime, daysLater = 0): number => {
  const day = new Date(base)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + daysLater, time.hour, time.minute, time.second).getTime()
}

export const nextAlarm = (now: number, time: ClockTime): number => {
  const today = atClock(now, time)
  return today > now ? today : atClock(now, time, 1)
}

export const clockAt = (at: number): ClockTime => {
  const date = new Date(at)
  return { hour: date.getHours(), minute: date.getMinutes(), second: date.getSeconds() }
}

const MONTHS: Partial<Record<Repeat, number>> = { monthly: 1, quarterly: 3, yearly: 12 }

export const advanced = (due: number, repeat: Repeat, anchorDay?: number): number => {
  const date = new Date(due)
  if (repeat === "daily" || repeat === "weekly")
    return new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate() + (repeat === "daily" ? 1 : 7),
      date.getHours(),
      date.getMinutes(),
      date.getSeconds(),
    ).getTime()
  const months = MONTHS[repeat]
  if (months === undefined) return due
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1)
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()
  const day = Math.min(anchorDay ?? date.getDate(), lastDay)
  return new Date(target.getFullYear(), target.getMonth(), day, date.getHours(), date.getMinutes(), date.getSeconds()).getTime()
}

export const nextAfter = (due: number, repeat: Repeat, now: number, anchorDay?: number): number | undefined => {
  if (repeat === "once") return undefined
  let next = advanced(due, repeat, anchorDay)
  for (let step = 0; next <= now && step < 100_000; step++) next = advanced(next, repeat, anchorDay)
  return next
}

export const stampOf = (at: number): string => `${DiaryWords.dayAt(at)} ${DiaryWords.timeAt(at)}`

export const spanOf = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`
  const days = Math.floor(hours / 24)
  return hours % 24 === 0 ? `${days} days` : `${days} days ${hours % 24} h`
}

export const whenOf = (due: number, now: number): string =>
  due <= now ? `now, as ${stampOf(due)} has passed` : `at ${stampOf(due)}, in ${spanOf(due - now)}`
