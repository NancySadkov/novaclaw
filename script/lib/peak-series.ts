import { appendFileSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"

import { peakRegressed } from "./memory-plan"

export interface Observation {
  readonly name: string
  readonly kind: "test" | "typecheck"
  readonly ok: boolean
  readonly ms: number
  readonly peakMb?: number
  readonly peakStatus?: PeakStatus
  readonly sampledMb?: number
  readonly workingSetMb?: number
  readonly foreignMb?: number
  readonly ownTicks?: number
  readonly hostCommitPct?: number
  readonly shards?: number
}

export type PeakStatus = "measured" | "discarded" | "unsampled" | "concurrent" | "sharded" | "capped"

export const MIN_RECORDED_OWN_TICKS = 3

export function classifyPeak(
  ownTicks: number,
  hasMeasuredPeak: boolean,
  hasDiscardedSample: boolean,
  overlapped = false,
  shards: number | undefined = 1,
  capped = false,
): PeakStatus {
  if (capped) return "capped"
  if (overlapped) return "concurrent"
  if ((shards ?? 1) > 1) return "sharded"
  if (hasDiscardedSample) return "discarded"
  if (ownTicks < MIN_RECORDED_OWN_TICKS) return "unsampled"
  return hasMeasuredPeak ? "measured" : "unsampled"
}

export interface Row {
  readonly run: string
  readonly scope: string
  readonly unit: string
  readonly kind: "test" | "typecheck"
  readonly ok: boolean
  readonly ms: number
  readonly shards: number
  readonly peakMb: number | null
  readonly peakStatus: PeakStatus
  readonly sampledMb: number | null
  readonly workingSetMb: number | null
  readonly foreignMb: number | null
  readonly ownTicks: number | null
  readonly hostCommitPct: number | null
  readonly profileMb: number | null
  readonly deltaMb: number | null
  readonly ratio: number | null
  readonly regressed: boolean | null
}

export const scopeLabel = (full: boolean, only: string | undefined): string =>
  only !== undefined ? `only=${only}` : full ? "full" : "default"

export const seriesPath = (repoRoot: string): string => join(repoRoot, "tmp", "peak-series.jsonl")

const round3 = (n: number) => Math.round(n * 1000) / 1000

export function buildRow(
  run: string,
  scope: string,
  observation: Observation,
  profile: Readonly<Record<string, number>>,
): Row {
  const observedPeakMb = Number.isFinite(observation.peakMb) ? (observation.peakMb as number) : null
  const ownTicks = Number.isFinite(observation.ownTicks) ? (observation.ownTicks as number) : null
  const thinSample = ownTicks !== null && ownTicks < MIN_RECORDED_OWN_TICKS && observation.peakStatus !== "discarded"
  const concurrent = observation.peakStatus === "concurrent"
  const shards = observation.shards ?? 1
  const sharded = shards > 1 || observation.peakStatus === "sharded"
  const capped = observation.peakStatus === "capped"
  const peakMb = thinSample || concurrent || sharded || capped ? null : observedPeakMb
  const fromProfile = profile[observation.name]
  const profileMb =
    typeof fromProfile === "number" && Number.isFinite(fromProfile) && fromProfile > 0 ? fromProfile : null
  const comparable = peakMb !== null && profileMb !== null
  const sampledMb = Number.isFinite(observation.sampledMb) ? (observation.sampledMb as number) : null
  const peakStatus: PeakStatus = capped
    ? "capped"
    : concurrent
      ? "concurrent"
      : sharded
        ? "sharded"
        : thinSample
          ? "unsampled"
          : (observation.peakStatus ?? (peakMb !== null ? "measured" : "unsampled"))
  return {
    run,
    scope,
    unit: observation.name,
    kind: observation.kind,
    ok: observation.ok,
    ms: observation.ms,
    shards,
    peakMb,
    peakStatus,
    sampledMb,
    workingSetMb: Number.isFinite(observation.workingSetMb) ? (observation.workingSetMb as number) : null,
    foreignMb: Number.isFinite(observation.foreignMb) ? (observation.foreignMb as number) : null,
    ownTicks,
    hostCommitPct: Number.isFinite(observation.hostCommitPct) ? (observation.hostCommitPct as number) : null,
    profileMb,
    deltaMb: comparable ? peakMb - profileMb : null,
    ratio: comparable ? round3(peakMb / profileMb) : null,
    regressed: comparable ? peakRegressed(profileMb, peakMb) : null,
  }
}

export const CONTAMINATED_HOST_COMMIT_PCT = 85
export const CONTAMINATED_FOREIGN_MB = 3000

export type RegressionVerdict = "clean" | "regressed" | "withheld"

export const regressionVerdict = (row: Row): { readonly verdict: RegressionVerdict; readonly reason: string } => {
  if (row.regressed !== true) return { verdict: "clean", reason: "" }
  if (row.hostCommitPct !== null && row.hostCommitPct >= CONTAMINATED_HOST_COMMIT_PCT)
    return { verdict: "withheld", reason: `host commit peaked ${row.hostCommitPct}% while this unit ran` }
  if (row.foreignMb !== null && row.foreignMb >= CONTAMINATED_FOREIGN_MB)
    return {
      verdict: "withheld",
      reason: `${row.foreignMb} MB of foreign memory beside a ${row.peakMb ?? "?"} MB peak`,
    }
  return { verdict: "regressed", reason: "" }
}

export const buildRows = (
  run: string,
  scope: string,
  observations: readonly Observation[],
  profile: Readonly<Record<string, number>>,
): Row[] => observations.filter((o) => o.kind === "test").map((o) => buildRow(run, scope, o, profile))

export const format = (rows: readonly Row[]): string => rows.map((row) => JSON.stringify(row)).join("\n") + "\n"

export type AppendOutcome =
  | { readonly ok: true; readonly path: string; readonly rows: number }
  | { readonly ok: false; readonly path: string; readonly reason: string }

export function append(path: string, rows: readonly Row[]): AppendOutcome {
  if (rows.length === 0) return { ok: true, path, rows: 0 }
  try {
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, format(rows), "utf8")
    return { ok: true, path, rows: rows.length }
  } catch (error) {
    return { ok: false, path, reason: error instanceof Error ? error.message : String(error) }
  }
}
