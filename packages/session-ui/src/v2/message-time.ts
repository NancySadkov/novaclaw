import * as Timestamp from "@novaclaw/schema/time"


export interface MessageTime {
  readonly label: string
  readonly full: string
  readonly iso: string
}

function parts(formatter: Intl.DateTimeFormat, date: Date): { y: string; m: string; d: string } {
  const out = { y: "", m: "", d: "" }
  for (const part of formatter.formatToParts(date)) {
    if (part.type === "year") out.y = part.value
    else if (part.type === "month") out.m = part.value
    else if (part.type === "day") out.d = part.value
  }
  return out
}

type MessageTimeFormatters = {
  readonly ymd: Intl.DateTimeFormat
  readonly clock: Intl.DateTimeFormat
  readonly dated: Intl.DateTimeFormat
  readonly complete: Intl.DateTimeFormat
}

const formatterCache = new Map<string, MessageTimeFormatters>()

const formattersFor = (locale: string | undefined): MessageTimeFormatters => {
  const key = locale ?? ""
  const cached = formatterCache.get(key)
  if (cached) return cached
  const value: MessageTimeFormatters = {
    ymd: new Intl.DateTimeFormat(locale, { year: "numeric", month: "numeric", day: "numeric" }),
    clock: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }),
    dated: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    complete: new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "medium" }),
  }
  formatterCache.set(key, value)
  return value
}

export const resetMessageTimeFormatterCache = (): void => formatterCache.clear()

export function messageTime(input: {
  readonly created: unknown
  readonly locale?: string | undefined
  readonly now?: number | undefined
}): MessageTime | undefined {
  const created = Timestamp.toEpochMillis(input.created)
  if (created === undefined) return undefined
  const date = Timestamp.toDate(created)!
  const locale = input.locale || undefined
  const now = new Date(input.now ?? Date.now())

  const { ymd, clock, dated, complete } = formattersFor(locale)
  const sameDay = (() => {
    const a = parts(ymd, date)
    const b = parts(ymd, now)
    return a.y === b.y && a.m === b.m && a.d === b.d
  })()

  return {
    label: sameDay ? clock.format(date) : dated.format(date),
    full: complete.format(date),
    iso: date.toISOString(),
  }
}
