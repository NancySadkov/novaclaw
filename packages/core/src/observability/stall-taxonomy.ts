export * as StallTaxonomy from "./stall-taxonomy"


export interface FailureRow {
  readonly kind: string
  readonly severity: Severity
  readonly monitoring: Monitoring
  readonly latest: string
  readonly count: number
  readonly lastAt: number
  readonly lastSession?: string
  lastClassification?: string
}

export interface RecentFailure {
  readonly at: number
  readonly cause: string
  readonly session?: string
  readonly classification?: string
}

export interface Snapshot {
  readonly startedAt: number
  readonly now: number
  readonly total: number
  readonly failures: ReadonlyArray<FailureRow>
  readonly recoveries: ReadonlyArray<{ readonly name: string; readonly count: number }>
  readonly recent: ReadonlyArray<RecentFailure>
}

const RECENT_LIMIT = 50

const startedAt = Date.now()
const failures = new Map<
  string,
  { latest: string; count: number; lastAt: number; lastSession?: string; lastClassification?: string }
>()
const recoveries = new Map<string, number>()
const recent: RecentFailure[] = []

export const EXPECTED_CLASSES: ReadonlySet<string> = new Set([
  "interrupted",
  "settled",
  "yielded",
  "superseded",
])

export type Severity = "stall" | "expected"

export type Monitoring = "always" | "opt-in"

export const EXPENSIVE_CLASSES: ReadonlySet<string> = new Set([
  "process-parked",
  "gc-pressure",
  "os-paging",
  "cpu-overload",
])

export const classify = (
  declared: string | undefined,
): { readonly kind: string; readonly severity: Severity; readonly monitoring: Monitoring } =>
  declared === undefined || declared.length === 0
    ? { kind: "unclassified", severity: "stall", monitoring: "always" }
    : { kind: declared, severity: EXPECTED_CLASSES.has(declared) ? "expected" : "stall", monitoring: EXPENSIVE_CLASSES.has(declared) ? "opt-in" : "always" }

export const kindOf = (cause: string): string =>
  cause
    // Quantities: the NUMBER varies, the unit is part of what the row MEANS ("for N seconds" reads).
    .replace(/\b\d[\d_]*(?:\.\d+)?\b/g, "N")
    // Parentheses carry the evidence (a path, a limit, a session id). Their CONTENT is what varies.
    .replace(/\([^)]*\)/g, "(…)")
    .replace(/\s+/g, " ")
    .trim()

export const recordFailure = (input: {
  readonly cause: string
  readonly session?: string
  readonly classification?: string
}): void => {
  const kind = input.classification === undefined ? kindOf(input.cause) : classify(input.classification).kind
  const now = Date.now()
  const existing = failures.get(kind)
  failures.set(kind, {
    latest: input.cause,
    count: (existing?.count ?? 0) + 1,
    lastAt: now,
    ...(input.session === undefined ? {} : { lastSession: input.session }),
    ...(input.classification === undefined ? {} : { lastClassification: input.classification }),
  })
  recent.push({
    at: now,
    cause: input.cause,
    ...(input.session === undefined ? {} : { session: input.session }),
    ...(input.classification === undefined ? {} : { classification: input.classification }),
  })
  if (recent.length > RECENT_LIMIT) recent.splice(0, recent.length - RECENT_LIMIT)
}

export const recordRecovery = (name: string): void => {
  recoveries.set(name, (recoveries.get(name) ?? 0) + 1)
}

const supervisorCounters = (): Array<{ name: string; count: number }> => {
  const positive = (key: string) => {
    const value = Number(process.env[key])
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined
  }
  const starts = positive("NOVACLAW_SUPERVISOR_STARTS")
  const kills = positive("NOVACLAW_SUPERVISOR_HEALTH_KILLS")
  return [
    ...(starts === undefined ? [] : [{ name: "supervisor.server-starts", count: starts }]),
    ...(kills === undefined ? [] : [{ name: "supervisor.health-kills", count: kills }]),
  ]
}

export const snapshot = (): Snapshot => {
  const rows = [...failures.entries()].map(([kind, row]) => ({ ...classify(kind), ...row }))
  return {
    startedAt,
    now: Date.now(),
    total: rows.reduce((sum, row) => sum + row.count, 0),
    failures: rows.sort((a, b) => b.count - a.count || b.lastAt - a.lastAt),
    recoveries: [...recoveries.entries()]
      .map(([name, count]) => ({ name, count }))
      .concat(supervisorCounters())
      .sort((a, b) => b.count - a.count),
    recent: [...recent].reverse(),
  }
}

export const reset = (): void => {
  failures.clear()
  recoveries.clear()
  recent.length = 0
}
