import type { ServerConnection } from "@/context/server"
import { instanceFetch } from "@/utils/instance-fetch"

export interface StallFailureRow {
  readonly kind: string
  readonly latest: string
  readonly count: number
  readonly lastAt: number
  readonly lastSession?: string
}

export interface StallTaxonomySnapshot {
  readonly startedAt: number
  readonly now: number
  readonly total: number
  readonly failures: ReadonlyArray<StallFailureRow>
  readonly recoveries: ReadonlyArray<{ readonly name: string; readonly count: number }>
  readonly recent: ReadonlyArray<{ readonly at: number; readonly cause: string; readonly session?: string }>
}

export function stallTaxonomy(server: ServerConnection.HttpBase) {
  return instanceFetch<StallTaxonomySnapshot>(server, { route: "api/stall-taxonomy" })
}
