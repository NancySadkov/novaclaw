export * as ProjectGrounding from "./project-grounding"

import fs from "node:fs/promises"
import { displayPath } from "../../util/path"

export const TOKEN_INTERVAL = 64 * 1024

export interface State {
  readonly directory: string
  readonly compactionID?: string
  readonly tokenAnchor: number
}

export interface Decision {
  readonly due: boolean
  readonly state?: State
}

export const decide = (
  input: {
    readonly enabled: boolean
    readonly directory: string
    readonly compactionID?: string
    readonly contextTokens: number
  },
  previous: State | undefined,
): Decision => {
  if (!input.enabled) return { due: false }

  const contextTokens = Math.max(0, Math.floor(input.contextTokens))
  if (previous === undefined || previous.directory !== input.directory) {
    return {
      due: true,
      state: {
        directory: input.directory,
        ...(input.compactionID === undefined ? {} : { compactionID: input.compactionID }),
        tokenAnchor: contextTokens,
      },
    }
  }

  if (input.compactionID !== undefined && input.compactionID !== previous.compactionID) {
    return {
      due: true,
      state: { directory: input.directory, compactionID: input.compactionID, tokenAnchor: contextTokens },
    }
  }

  if (contextTokens - previous.tokenAnchor >= TOKEN_INTERVAL) {
    const intervals = Math.floor((contextTokens - previous.tokenAnchor) / TOKEN_INTERVAL)
    return {
      due: true,
      state: { ...previous, tokenAnchor: previous.tokenAnchor + intervals * TOKEN_INTERVAL },
    }
  }

  return { due: false, state: previous }
}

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
    "Keep project writes inside the working folder unless the user explicitly approves a different location.",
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
