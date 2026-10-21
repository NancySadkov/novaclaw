import type { StallTaxonomySnapshot } from "@/utils/stall-taxonomy-api"


export const stallWindowLabel = (snapshot: StallTaxonomySnapshot, now: number = Date.now()): string => {
  const clock = new Date(snapshot.startedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
  const minutes = Math.max(0, Math.round((now - snapshot.startedAt) / 60_000))
  return `since ${clock} · ${minutes < 1 ? "under a minute" : `${minutes} min`}`
}

export const stallSummary = (snapshot: StallTaxonomySnapshot): string => {
  if (snapshot.total === 0) return "No drain failures recorded since this instance started."
  if (snapshot.total === 1) return "1 drain failure since this instance started."
  return `${snapshot.total} drain failures since this instance started.`
}

export interface StallRow {
  readonly kind: string
  readonly latest: string
  readonly count: number
  readonly share: number
  readonly lastAt: number
  readonly lastSession?: string
}

export const stallRows = (snapshot: StallTaxonomySnapshot): ReadonlyArray<StallRow> =>
  [...snapshot.failures]
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt)
    .map((row) => ({
      kind: row.kind,
      latest: row.latest,
      count: row.count,
      share: snapshot.total === 0 ? 0 : Math.round((row.count / snapshot.total) * 100),
      lastAt: row.lastAt,
      ...(row.lastSession === undefined ? {} : { lastSession: row.lastSession }),
    }))

export const recoveryLabel = (name: string): string => {
  switch (name) {
    case "session.lease.stale.recovered":
      return "Reclaimed a lease whose owner had died"
    case "session.interrupted.resumed":
      return "Resumed a turn interrupted by process loss"
    case "supervisor.server-starts":
      return "The supervisor started this server (its own lifetime)"
    case "supervisor.health-kills":
      return "The supervisor killed a server that stopped answering, and restarted it"
    default:
      return name
  }
}

export const stallDetail = (latest: string, limit = 220): string =>
  latest.length <= limit ? latest : `${latest.slice(0, limit - 1)}…`
