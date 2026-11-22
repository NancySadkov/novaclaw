export * as ProjectGrounding from "./project-grounding"

import fs from "node:fs/promises"
import { displayPath } from "../../util/path"

export const isInformativeRoot = (root: string, directory: string): boolean => {
  if (root === directory) return false
  const normalized = root.replace(/[\\/]+$/, "")
  return normalized !== "" && !/^[A-Za-z]:$/.test(normalized)
}

export const MAX_LISTED_ENTRIES = 40

export interface Entry {
  readonly name: string
  readonly directory: boolean
}

export const renderEntries = (entries: ReadonlyArray<Entry>, total: number): string[] => {
  if (entries.length === 0) return []
  const names = entries.map((entry) => (entry.directory ? `${entry.name}/` : entry.name))
  const hidden = total - entries.length
  return [
    `Files here (${total}): ${names.join(", ")}` +
      (hidden > 0 ? ` — and ${hidden} more not listed; use \`glob\` or \`read\` on the folder to see them.` : ""),
  ]
}

export const render = (
  location: {
    readonly directory: string
    readonly root: string
    readonly vcs?: { readonly type: string }
  },
  listing?: { readonly entries: ReadonlyArray<Entry>; readonly total: number },
): string =>
  [
    `Current working folder: ${displayPath(location.directory)}`,
    ...(isInformativeRoot(location.root, location.directory) ? [`Project root: ${displayPath(location.root)}`] : []),
    ...(location.vcs?.type === "git" ? ["This project uses Git."] : []),
    ...(listing ? renderEntries(listing.entries, listing.total) : []),
  ].join("\n")

export const readListing = async (
  directory: string,
  limit: number = MAX_LISTED_ENTRIES,
): Promise<{ readonly entries: ReadonlyArray<Entry>; readonly total: number } | undefined> => {
  try {
    const found = await fs.readdir(directory, { withFileTypes: true })
    const entries = found
      .map((entry) => ({ name: entry.name, directory: entry.isDirectory() }))
      .sort((left, right) => left.name.localeCompare(right.name))
    return { entries: entries.slice(0, Math.max(0, limit)), total: entries.length }
  } catch {
    return undefined
  }
}
