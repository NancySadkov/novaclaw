
export type PeakProfile = Readonly<Record<string, number>>

export interface Demand {
  readonly commitPeakMb: number
  readonly residentPeakMb: number
}

export interface Headroom {
  readonly commitBytes: number
  readonly residentBytes: number
}

const MB = 1024 ** 2

export const WHOLE_HEADROOM_FACTOR = 1.3

export const SLACK_BYTES = 512 * MB

export const MIN_VIABLE_BYTES = 1200 * MB

export const UNPROFILED_PEAK_MB = 1200
export const UNPROFILED_RESIDENT_MB = 1200

export const MAX_SHARDS = 8

export const IMPLAUSIBLE_PEAK_MB = 32_768

export type Plan =
  | { readonly mode: "whole"; readonly commitRequiredBytes: number; readonly residentRequiredBytes: number }
  /**
   * ⚠️ **A WEAKER RESULT, and it must be reported as one.** Splitting a unit changes which files
   * share a process, and that changes behaviour: measured 2026-08-05, eight green batches over
   * `core` concealed a wedge that only exists when the unit runs whole, and `--shard=1/2` wedged
   * where the whole unit did not. A sharded pass is most of the signal, not the gate.
   */
  | {
      readonly mode: "sharded"
      readonly shards: number
      readonly commitRequiredBytes: number
      readonly residentRequiredBytes: number
    }
  | { readonly mode: "refuse"; readonly commitRequiredBytes: number; readonly residentRequiredBytes: number }

export const requiredBytes = (peakMb: number): number => Math.round(peakMb * MB * WHOLE_HEADROOM_FACTOR) + SLACK_BYTES

export const reservedBytes = (peakMb: number): number => Math.round(peakMb * MB * WHOLE_HEADROOM_FACTOR)

export function planFor(demand: Demand, headroom: Headroom): Plan {
  const commitRequiredBytes = requiredBytes(demand.commitPeakMb)
  const residentRequiredBytes = requiredBytes(demand.residentPeakMb)
  const result = { commitRequiredBytes, residentRequiredBytes }
  if (!Number.isFinite(headroom.commitBytes) || !Number.isFinite(headroom.residentBytes))
    return { mode: "whole", ...result }
  if (headroom.commitBytes >= commitRequiredBytes && headroom.residentBytes >= residentRequiredBytes)
    return { mode: "whole", ...result }
  if (headroom.commitBytes < MIN_VIABLE_BYTES || headroom.residentBytes < MIN_VIABLE_BYTES)
    return { mode: "refuse", ...result }
  const pressure = Math.max(
    commitRequiredBytes / headroom.commitBytes,
    residentRequiredBytes / headroom.residentBytes,
  )
  const shards = Math.min(MAX_SHARDS, Math.max(2, Math.ceil(pressure)))
  return { mode: "sharded", shards, ...result }
}

export const peakFor = (profile: PeakProfile, unit: string): number => profile[unit] ?? UNPROFILED_PEAK_MB

export const demandFor = (commit: PeakProfile, resident: PeakProfile, unit: string): Demand => ({
  commitPeakMb: peakFor(commit, unit),
  residentPeakMb: resident[unit] ?? UNPROFILED_RESIDENT_MB,
})

export function unitsThatFit(
  commit: PeakProfile,
  resident: PeakProfile,
  units: readonly string[],
  headroom: Headroom,
): string[] {
  return units.filter((unit) => planFor(demandFor(commit, resident, unit), headroom).mode === "whole")
}

export function unrecordableUnits(profile: PeakProfile, ceilingMb: number = IMPLAUSIBLE_PEAK_MB): string[] {
  return Object.entries(profile)
    .filter(([, mb]) => mb >= ceilingMb)
    .map(([unit]) => unit)
    .sort()
}

export const peakRegressed = (baselineMb: number, observedMb: number): boolean =>
  observedMb > baselineMb * 1.5 + 256
