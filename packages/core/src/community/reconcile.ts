export * as CommunityReconcile from "./reconcile"

import { createHash } from "node:crypto"


export const BUCKETS = 64

export const bucketOf = (id: string, buckets: number = BUCKETS): number => {
  const first = parseInt(id.slice(0, 4), 16)
  return Number.isNaN(first) ? 0 : first % buckets
}

export const summarize = (ids: readonly string[], buckets: number = BUCKETS): string[] => {
  const grouped: string[][] = Array.from({ length: buckets }, () => [])
  for (const id of ids) grouped[bucketOf(id, buckets)]!.push(id)
  return grouped.map((bucket) => {
    if (bucket.length === 0) return ""
    const hash = createHash("sha256")
    for (const id of [...bucket].sort()) hash.update(id)
    return hash.digest("hex")
  })
}

export const differing = (mine: readonly string[], theirs: readonly string[]): number[] => {
  if (mine.length !== theirs.length) return Array.from({ length: mine.length }, (_, i) => i)
  const out: number[] = []
  for (let i = 0; i < mine.length; i++) if (mine[i] !== theirs[i]) out.push(i)
  return out
}

export const idsIn = (
  ids: readonly string[],
  buckets: readonly number[],
  total: number = BUCKETS,
): string[] => {
  const wanted = new Set(buckets)
  return ids.filter((id) => wanted.has(bucketOf(id, total)))
}

export const missing = (offered: readonly string[], mine: readonly string[]): string[] => {
  const held = new Set(mine)
  return offered.filter((id) => !held.has(id))
}

export const MAX_IDS_PER_ANSWER = 1_024

export const answerIds = (held: readonly string[], asked: readonly number[]): string[] =>
  idsIn(held, asked.slice(0, BUCKETS)).slice(0, MAX_IDS_PER_ANSWER)
