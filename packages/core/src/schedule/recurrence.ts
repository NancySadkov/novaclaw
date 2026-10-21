
export type EpochMillis = number

export interface HM {
  readonly hour: number
  readonly minute: number
}

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

export type Recurrence =
  | { readonly kind: "once"; readonly at: EpochMillis }
  | { readonly kind: "daily"; readonly time: HM; readonly zone?: string }
  | { readonly kind: "weekly"; readonly time: HM; readonly weekdays: ReadonlyArray<Weekday>; readonly zone?: string }
  | { readonly kind: "monthly"; readonly time: HM; readonly day: number; readonly zone?: string }
  | {
      readonly kind: "yearly"
      readonly time: HM
      readonly month: number
      readonly day: number
      readonly zone?: string
    }

const MINUTE = 60_000
const HALF_DAY = 12 * 60 * MINUTE
const MAX_SCAN_DAYS = 800

export const daysInMonth = (year: number, month1: number): number => new Date(Date.UTC(year, month1, 0)).getUTCDate()

export const zoneOf = (rec: Recurrence): string | undefined => (rec.kind === "once" ? undefined : rec.zone)

export const withZone = (rec: Recurrence, zone: string | undefined): Recurrence =>
  rec.kind === "once" || zone === undefined || rec.zone !== undefined ? rec : { ...rec, zone }

export const sameRecurrence = (a: Recurrence, b: Recurrence): boolean => {
  if (a.kind !== b.kind) return false
  if (a.kind === "once") return a.at === (b as typeof a).at
  const other = b as Exclude<Recurrence, { kind: "once" }>
  if (a.time.hour !== other.time.hour || a.time.minute !== other.time.minute) return false
  if (a.zone !== other.zone) return false
  switch (a.kind) {
    case "daily":
      return true
    case "weekly": {
      const mine = a.weekdays
      const theirs = (other as typeof a).weekdays
      return mine.length === theirs.length && mine.every((d, i) => d === theirs[i])
    }
    case "monthly":
      return a.day === (other as typeof a).day
    case "yearly":
      return a.day === (other as typeof a).day && a.month === (other as typeof a).month
  }
}

const formatters = new Map<string, Intl.DateTimeFormat | null>()
const formatterFor = (zone: string): Intl.DateTimeFormat | null => {
  const cached = formatters.get(zone)
  if (cached !== undefined) return cached
  let made: Intl.DateTimeFormat | null = null
  try {
    made = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
  } catch {
    made = null
  }
  formatters.set(zone, made)
  return made
}

interface WallParts {
  readonly year: number
  readonly month0: number
  readonly day: number
  readonly hour: number
  readonly minute: number
  readonly second: number
}

const wallPartsAt = (fmt: Intl.DateTimeFormat, instant: EpochMillis): WallParts => {
  const parts = fmt.formatToParts(new Date(instant))
  const read = (type: string): number => {
    const found = parts.find((part) => part.type === type)
    return found === undefined ? 0 : Number(found.value)
  }
  return {
    year: read("year"),
    month0: read("month") - 1,
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  }
}

const offsetMinAt = (fmt: Intl.DateTimeFormat, instant: EpochMillis): number => {
  const wall = wallPartsAt(fmt, instant)
  const asUtc = Date.UTC(wall.year, wall.month0, wall.day, wall.hour, wall.minute, wall.second)
  return Math.round((asUtc - Math.floor(instant / 1000) * 1000) / MINUTE)
}

export const zoneOffsetMinutes = (zone: string, instant: EpochMillis): number | undefined => {
  const fmt = formatterFor(zone)
  return fmt === null ? undefined : offsetMinAt(fmt, instant)
}

const instantForWall = (
  fmt: Intl.DateTimeFormat,
  year: number,
  month0: number,
  day: number,
  hour: number,
  minute: number,
): EpochMillis => {
  const nominal = Date.UTC(year, month0, day, hour, minute)
  const estimate = nominal - offsetMinAt(fmt, nominal) * MINUTE
  const earlyOffset = offsetMinAt(fmt, estimate - HALF_DAY)
  const lateOffset = offsetMinAt(fmt, estimate + HALF_DAY)
  const early = nominal - earlyOffset * MINUTE
  const late = nominal - lateOffset * MINUTE
  const earlyValid = offsetMinAt(fmt, early) === earlyOffset
  const lateValid = offsetMinAt(fmt, late) === lateOffset
  if (earlyValid && lateValid) return Math.min(early, late)
  if (earlyValid) return early
  if (lateValid) return late
  return Math.max(early, late)
}

const matchesDay = (rec: Recurrence, year: number, month1: number, day: number, weekday: Weekday): boolean => {
  switch (rec.kind) {
    case "once":
      return false
    case "daily":
      return true
    case "weekly":
      return rec.weekdays.includes(weekday)
    case "monthly":
      return day === Math.min(rec.day, daysInMonth(year, month1))
    case "yearly":
      return month1 === rec.month && day === Math.min(rec.day, daysInMonth(year, month1))
  }
}

export type Zoning =
  | { readonly kind: "zone"; readonly name: string; readonly format: Intl.DateTimeFormat }
  | { readonly kind: "offset"; readonly minutes: number }

export const zoningOf = (rec: Recurrence, tzOffsetMin: number): Zoning => {
  const zone = zoneOf(rec)
  if (zone !== undefined) {
    const format = formatterFor(zone)
    if (format !== null) return { kind: "zone", name: zone, format }
  }
  return { kind: "offset", minutes: tzOffsetMin }
}

export const nextFire = (rec: Recurrence, after: EpochMillis, tzOffsetMin = 0): EpochMillis | null => {
  if (rec.kind === "once") return rec.at > after ? rec.at : null

  const zoning = zoningOf(rec, tzOffsetMin)
  const off = zoning.kind === "offset" ? zoning.minutes * MINUTE : 0
  const start =
    zoning.kind === "zone"
      ? wallPartsAt(zoning.format, after)
      : (() => {
          const wall = new Date(after + off)
          return { year: wall.getUTCFullYear(), month0: wall.getUTCMonth(), day: wall.getUTCDate() }
        })()
  let year = start.year
  let month0 = start.month0
  let day = start.day

  for (let i = 0; i < MAX_SCAN_DAYS; i++) {
    const weekday = new Date(Date.UTC(year, month0, day)).getUTCDay() as Weekday
    if (matchesDay(rec, year, month0 + 1, day, weekday)) {
      const fire =
        zoning.kind === "zone"
          ? instantForWall(zoning.format, year, month0, day, rec.time.hour, rec.time.minute)
          : Date.UTC(year, month0, day, rec.time.hour, rec.time.minute) - off
      if (fire > after) return fire
    }
    const next = new Date(Date.UTC(year, month0, day + 1))
    year = next.getUTCFullYear()
    month0 = next.getUTCMonth()
    day = next.getUTCDate()
  }
  return null
}

export * as Recurrence from "./recurrence"
