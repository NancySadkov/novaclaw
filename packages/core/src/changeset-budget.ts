export * as ChangesetBudget from "./changeset-budget"


export const MAX_DIFF_FILES = 300
export const MAX_DIFF_BYTES = 4 * 1024 * 1024

export interface Limits {
  readonly maxFiles?: number
  readonly maxBytes?: number
}

export interface Spent {
  readonly files: number
  readonly bytes: number
}

export function withinBudget(spent: Spent, limits: Limits = {}): boolean {
  return spent.files < (limits.maxFiles ?? MAX_DIFF_FILES) && spent.bytes < (limits.maxBytes ?? MAX_DIFF_BYTES)
}

export function exceededBy(spent: Spent, limits: Limits = {}): "count" | "bytes" {
  return spent.files >= (limits.maxFiles ?? MAX_DIFF_FILES) ? "count" : "bytes"
}

export function omittedPatch(reason: "count" | "bytes", limits: Limits = {}): string {
  if (reason === "count")
    return `(diff omitted — change set exceeds the ${limits.maxFiles ?? MAX_DIFF_FILES}-file display budget. You have NOT seen this change; do not review or conclude from it — read the file directly if it matters)`
  return `(diff omitted — change set exceeds the ${Math.round((limits.maxBytes ?? MAX_DIFF_BYTES) / 1024 / 1024)} MB diff budget. You have NOT seen this change; do not review or conclude from it — read the file directly if it matters)`
}


export const MAX_LISTED_FILES = 500

export function truncatedListLabel(omitted: number): string {
  return `(+${omitted} more changed files)`
}

export function truncatedListPatch(total: number, listed: number): string {
  return (
    `(file list truncated for display — showing ${listed} of ${total} changed files; ` +
    `the remaining ${total - listed} are aggregated into this row's +/- counts. ` +
    `Revert is unaffected: it restores from snapshots, not this list.)`
  )
}
