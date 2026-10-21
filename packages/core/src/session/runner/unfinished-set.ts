export * as UnfinishedSet from "./unfinished-set"

import path from "node:path"


const COLLECTION_CUES = [
  "each",
  "every",
  "all of",
  "all the",
  "all",
  "both",
  "them all",
  "one by one",
  "list the",
] as const

const CUE_MATCHERS: readonly RegExp[] = COLLECTION_CUES.map((cue) => new RegExp(String.raw`\b${cue}\b`, "i"))

const SET_SUBJECT = String.raw`(?:files?|images?|icons?|pictures?|photos?|screenshots?|glyphs?|pngs?|jpe?gs?|webps?|gifs?|svgs?)`
const SET_MODIFIER = String.raw`(?:(?:the|these|those|remaining|first|top|initial|matching|requested|named|uploaded|attached|png|jpe?g|webp|gif|svg|\d+)\s+)*`
const CUE_THEN_SUBJECT = new RegExp(
  String.raw`\b(?:each(?:\s+of)?|every|all(?:\s+of)?|both|list)\s+${SET_MODIFIER}${SET_SUBJECT}\b`,
  "i",
)
const SUBJECT_THEN_CUE = new RegExp(String.raw`\b${SET_SUBJECT}\s+one\s+by\s+one\b`, "i")

export const asksForSet = (userText: string): boolean =>
  CUE_THEN_SUBJECT.test(userText) ||
  SUBJECT_THEN_CUE.test(userText) ||
  (requestedNames(userText).length >= 2 && CUE_MATCHERS.some((matcher) => matcher.test(userText)))

export const STEER_BATCH = 10

export const MAX_STEER_ROUNDS = 40

export const MAX_BARREN_ROUNDS = 3

export const MAX_ENUMERATED_SET = 1_000

export const roundCeiling = (available: number): number => Math.max(MAX_STEER_ROUNDS, available * 2)

export const requestedLimit = (userText: string): number | undefined => {
  const text = userText.toLowerCase()
  const ordinal = /\b(?:first|top|initial)\s+(\d{1,4})\b/.exec(text)
  if (ordinal?.[1]) return Number(ordinal[1])
  const bare = /\b(\d{1,4})\s+(?:of\s+the\s+)?(?:png|jpe?g|image|images|file|files|icon|icons|picture|pictures)\b/.exec(
    text,
  )
  if (bare?.[1]) return Number(bare[1])
  return undefined
}

export const setDirectory = (openedPaths: readonly string[]): string | undefined => {
  const counts = new Map<string, number>()
  for (const raw of openedPaths) {
    const parts = raw.replaceAll("\\", "/").split("/")
    if (parts.length < 2) continue
    const directory = parts.slice(0, -1).join("/")
    if (directory === "") continue
    counts.set(directory, (counts.get(directory) ?? 0) + 1)
  }
  let best: string | undefined
  let bestCount = 0
  for (const [directory, count] of counts)
    if (count > bestCount) {
      best = directory
      bestCount = count
    }
  return best
}

export const resolveSetDirectory = (locationDirectory: string, attemptedPaths: readonly string[]): string => {
  const directory = setDirectory(attemptedPaths)
  return directory === undefined ? locationDirectory : path.resolve(locationDirectory, directory)
}

export interface Coverage {
  readonly available: ReadonlyArray<string>
  readonly opened: ReadonlyArray<string>
}

const leaf = (path: string): string => {
  const parts = path.split(/[\\/]/)
  return (parts[parts.length - 1] ?? path).toLowerCase()
}

export const untouched = (coverage: Coverage): ReadonlyArray<string> => {
  const opened = new Set(coverage.opened.map(leaf))
  return coverage.available.filter((name) => !opened.has(leaf(name)))
}

const NAME_SEPARATOR = /[^A-Za-z0-9_\-./\\]+/
const NAME_TOKEN = /^[A-Za-z0-9_\-./\\]*[A-Za-z0-9_-]\.[A-Za-z0-9]{1,8}$/

export const requestedNames = (userText: string): ReadonlyArray<string> => {
  const found: string[] = []
  const seen = new Set<string>()
  for (const token of userText.split(NAME_SEPARATOR)) {
    const candidate = token.replace(/[./\\]+$/, "")
    if (!NAME_TOKEN.test(candidate)) continue
    const name = leaf(candidate)
    if (seen.has(name)) continue
    seen.add(name)
    found.push(candidate)
  }
  return found
}

export const scopeAvailable = (input: {
  readonly listing: ReadonlyArray<string>
  readonly named: ReadonlyArray<string>
  readonly limit: number | undefined
}): ReadonlyArray<string> => {
  const named = new Set(input.named.map(leaf))
  const assigned = input.listing.filter((entry) => named.has(leaf(entry)))
  if (assigned.length >= 2 && (input.limit === undefined || input.limit <= assigned.length)) return assigned
  if (input.limit !== undefined) return input.listing.slice(0, input.limit)
  return input.listing
}

export const shouldContinue = (input: {
  readonly asked: boolean
  readonly coverage: Coverage
  readonly rounds: number
  readonly barren?: number
}): boolean => {
  if (!input.asked) return false
  if ((input.barren ?? 0) >= MAX_BARREN_ROUNDS) return false
  if (input.rounds >= roundCeiling(input.coverage.available.length)) return false
  if (input.coverage.available.length <= 1) return false
  return untouched(input.coverage).length > 0
}
