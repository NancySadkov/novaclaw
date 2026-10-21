export * as CommunitySeeds from "./seeds"

import { Effect } from "effect"


export const DEFAULT_SEED_HOST: string | undefined = undefined

export const MAX_SEEDS = 8

export const LOOKUP_TIMEOUT_MS = 3_000

export const parse = (records: ReadonlyArray<ReadonlyArray<string>>): ReadonlyArray<string> => {
  const seen = new Set<string>()
  for (const record of records) {
    const joined = record.join("").trim()
    for (const candidate of joined.split(/[\s,]+/)) {
      const address = candidate.trim()
      if (address === "") continue
      if (!/^[A-Za-z0-9._:\-[\]/]+$/.test(address)) continue
      seen.add(address)
      if (seen.size >= MAX_SEEDS) return [...seen]
    }
  }
  return [...seen]
}

export const resolve = Effect.fn("CommunitySeeds.resolve")(function* (input?: {
  readonly host?: string
  readonly lookup?: (host: string) => Promise<ReadonlyArray<ReadonlyArray<string>>>
  readonly settings?: { readonly enabled?: boolean; readonly host?: string }
}) {
  if (input?.settings?.enabled === false) return []
  const host = input?.host ?? input?.settings?.host ?? DEFAULT_SEED_HOST
  if (host === undefined) return []
  const lookup =
    input?.lookup ??
    ((name: string) => import("node:dns/promises").then((dns) => dns.resolveTxt(name) as Promise<string[][]>))
  const records = yield* Effect.tryPromise(() => lookup(host)).pipe(
    Effect.timeoutOption(LOOKUP_TIMEOUT_MS),
    Effect.catchCause(() => Effect.succeedNone),
  )
  if (records._tag === "None") return []
  return parse(records.value)
})
