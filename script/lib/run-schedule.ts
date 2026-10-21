
export interface Reservation {
  readonly unit: string
  readonly commitBytes: number
  readonly residentBytes: number
  readonly profiled: boolean
}

export interface Budget {
  readonly commitBytes: number
  readonly residentBytes: number
}

export type Admission = { readonly admit: true } | { readonly admit: false; readonly reason: string }

export const poolBudget = (headroom: Budget, slackBytes: number): Budget => ({
  commitBytes: Math.max(0, headroom.commitBytes - slackBytes),
  residentBytes: Math.max(0, headroom.residentBytes - slackBytes),
})

export const DEFAULT_MAX_CONCURRENCY = 4

const RESERVED_CORES = 2

export function concurrencyCap(cpus: number, forced?: string | undefined): number {
  const parsed = Number(forced)
  if (Number.isFinite(parsed) && parsed >= 1) return Math.floor(parsed)
  const usable = Number.isFinite(cpus) ? Math.floor(cpus) - RESERVED_CORES : 0
  return Math.max(1, Math.min(DEFAULT_MAX_CONCURRENCY, usable))
}

export function admits(
  budget: Budget,
  inFlight: readonly Reservation[],
  candidate: Reservation,
  cap: number,
): Admission {
  if (inFlight.length === 0) return { admit: true }
  if (inFlight.length >= cap) return { admit: false, reason: `at the concurrency cap of ${cap}` }
  if (!candidate.profiled)
    return { admit: false, reason: `${candidate.unit} has no measured memory profile, so it runs alone` }
  const unprofiled = inFlight.find((r) => !r.profiled)
  if (unprofiled)
    return { admit: false, reason: `${unprofiled.unit} has no measured memory profile and is running alone` }
  const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`
  const heldCommit = inFlight.reduce((a, r) => a + r.commitBytes, 0)
  const heldResident = inFlight.reduce((a, r) => a + r.residentBytes, 0)
  if (heldCommit + candidate.commitBytes > budget.commitBytes)
    return {
      admit: false,
      reason:
        `commit budget: ${inFlight.length} unit(s) hold ${gb(heldCommit)} of ${gb(budget.commitBytes)}, ` +
        `and ${candidate.unit} needs ${gb(candidate.commitBytes)}`,
    }
  if (heldResident + candidate.residentBytes > budget.residentBytes)
    return {
      admit: false,
      reason:
        `resident budget: ${inFlight.length} unit(s) hold ${gb(heldResident)} of ${gb(budget.residentBytes)}, ` +
        `and ${candidate.unit} needs ${gb(candidate.residentBytes)}`,
    }
  return { admit: true }
}

export function observedCosts(seriesText: string): Map<string, number> {
  const samples = new Map<string, number[]>()
  for (const line of seriesText.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let row: { unit?: unknown; kind?: unknown; ok?: unknown; ms?: unknown }
    try {
      row = JSON.parse(trimmed) as typeof row
    } catch {
      continue
    }
    if (row.kind !== "test" || row.ok !== true) continue
    if (typeof row.unit !== "string" || typeof row.ms !== "number" || !Number.isFinite(row.ms)) continue
    const bucket = samples.get(row.unit)
    if (bucket) bucket.push(row.ms)
    else samples.set(row.unit, [row.ms])
  }
  const costs = new Map<string, number>()
  for (const [unit, values] of samples) {
    values.sort((a, b) => a - b)
    costs.set(unit, values[Math.floor(values.length / 2)] ?? 0)
  }
  return costs
}

export function orderByCost<T>(
  units: readonly T[],
  nameOf: (unit: T) => string,
  costs: ReadonlyMap<string, number>,
): T[] {
  return units
    .map((unit, index) => ({ unit, index, cost: costs.get(nameOf(unit)) }))
    .sort((a, b) => {
      if (a.cost === undefined && b.cost === undefined) return a.index - b.index
      if (a.cost === undefined) return 1
      if (b.cost === undefined) return -1
      return b.cost - a.cost || a.index - b.index
    })
    .map((entry) => entry.unit)
}
