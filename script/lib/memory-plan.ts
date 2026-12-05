export type PeakProfile = Readonly<Record<string, number>>

export interface Demand {
  readonly commitPeakMb: number
}

export interface Headroom {
  readonly commitBytes: number
}

const MB = 1024 ** 2

export const WHOLE_HEADROOM_FACTOR = 1.3

export const SLACK_BYTES = 512 * MB

export const MIN_VIABLE_BYTES = 1200 * MB

export const UNPROFILED_PEAK_MB = 1200

export const MAX_SHARDS = 8

export const IMPLAUSIBLE_PEAK_MB = 32_768

export type Plan =
  | { readonly mode: "whole"; readonly commitRequiredBytes: number }
  | { readonly mode: "sharded"; readonly shards: number; readonly commitRequiredBytes: number }
  | { readonly mode: "refuse"; readonly commitRequiredBytes: number }

export const requiredBytes = (peakMb: number): number => Math.round(peakMb * MB * WHOLE_HEADROOM_FACTOR) + SLACK_BYTES

export const reservedBytes = (peakMb: number): number => Math.round(peakMb * MB * WHOLE_HEADROOM_FACTOR)

export function planFor(demand: Demand, headroom: Headroom): Plan {
  const commitRequiredBytes = requiredBytes(demand.commitPeakMb)
  if (!Number.isFinite(headroom.commitBytes)) return { mode: "whole", commitRequiredBytes }
  if (headroom.commitBytes >= commitRequiredBytes) return { mode: "whole", commitRequiredBytes }
  if (headroom.commitBytes < MIN_VIABLE_BYTES) return { mode: "refuse", commitRequiredBytes }
  const shards = Math.min(MAX_SHARDS, Math.max(2, Math.ceil(commitRequiredBytes / headroom.commitBytes)))
  return { mode: "sharded", shards, commitRequiredBytes }
}

export const peakFor = (profile: PeakProfile, unit: string): number => profile[unit] ?? UNPROFILED_PEAK_MB

export const demandFor = (commit: PeakProfile, unit: string): Demand => ({ commitPeakMb: peakFor(commit, unit) })

export function unitsThatFit(commit: PeakProfile, units: readonly string[], headroom: Headroom): string[] {
  return units.filter((unit) => planFor(demandFor(commit, unit), headroom).mode === "whole")
}

export function unrecordableUnits(profile: PeakProfile, ceilingMb: number = IMPLAUSIBLE_PEAK_MB): string[] {
  return Object.entries(profile)
    .filter(([, mb]) => mb >= ceilingMb)
    .map(([unit]) => unit)
    .sort()
}

export const peakRegressed = (baselineMb: number, observedMb: number): boolean =>
  observedMb > baselineMb * 1.5 + 256
