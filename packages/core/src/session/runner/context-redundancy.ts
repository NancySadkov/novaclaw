
export * as ContextRedundancy from "./context-redundancy"

export const SHINGLE_SIZE = 5

export const SIMILARITY_THRESHOLD = 0.8

export const COVERAGE_THRESHOLD = 0.9

export const MIN_SHINGLE_CARDINALITY = 32

export const MIN_SHINGLE_DENSITY = 0.25

export const MAX_UNIQUE_SHINGLES_LOST = 16

export const MAX_GROUP_MEMBERS = 16

export const lexicalWords = (text: string): string[] => {
  const out: string[] = []
  for (const word of text.toLowerCase().split(/[^\p{L}\p{N}_]+/u)) if (word.length > 0) out.push(word)
  return out
}

const FNV_OFFSET = 0x811c9dc5
const FNV_PRIME = 0x01000193
const SEPARATOR = 0x20

const hashShingle = (words: ReadonlyArray<string>, from: number, size: number): number => {
  let hash = FNV_OFFSET
  for (let w = from; w < from + size; w++) {
    const word = words[w]!
    for (let i = 0; i < word.length; i++) {
      hash ^= word.charCodeAt(i)
      hash = Math.imul(hash, FNV_PRIME)
    }
    hash ^= SEPARATOR
    hash = Math.imul(hash, FNV_PRIME)
  }
  return hash >>> 0
}

export interface ShingleProfile {
  readonly set: ReadonlySet<number>
  readonly positions: number
}

export const shingleProfile = (text: string): ShingleProfile => {
  const words = lexicalWords(text)
  const out = new Set<number>()
  if (words.length === 0) return { set: out, positions: 0 }
  if (words.length < SHINGLE_SIZE) {
    out.add(hashShingle(words, 0, words.length))
    return { set: out, positions: 1 }
  }
  const positions = words.length - SHINGLE_SIZE + 1
  for (let i = 0; i < positions; i++) out.add(hashShingle(words, i, SHINGLE_SIZE))
  return { set: out, positions }
}

export const shingles = (text: string): ReadonlySet<number> => shingleProfile(text).set

const intersectionSize = (a: ReadonlySet<number>, b: ReadonlySet<number>): number => {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  let count = 0
  for (const value of small) if (large.has(value)) count++
  return count
}

export const jaccard = (a: ReadonlySet<number>, b: ReadonlySet<number>): number => {
  if (a.size === 0 || b.size === 0) return 0
  const intersection = intersectionSize(a, b)
  const union = a.size + b.size - intersection
  return union === 0 ? 0 : intersection / union
}

export const coverage = (candidate: ReadonlySet<number>, cover: ReadonlySet<number>): number => {
  if (candidate.size === 0 || cover.size === 0) return 0
  return intersectionSize(candidate, cover) / candidate.size
}

export interface RedundancyVerdict {
  readonly redundant: boolean
  readonly jaccard: number
  readonly coverage: number
  readonly uniqueLost: number
}

export const redundancyVerdict = (candidate: ReadonlySet<number>, cover: ReadonlySet<number>): RedundancyVerdict => {
  const similarity = jaccard(candidate, cover)
  const overlap = coverage(candidate, cover)
  const uniqueLost = candidate.size - intersectionSize(candidate, cover)
  const matched = similarity >= SIMILARITY_THRESHOLD || overlap >= COVERAGE_THRESHOLD
  return {
    redundant: matched && uniqueLost <= MAX_UNIQUE_SHINGLES_LOST,
    jaccard: similarity,
    coverage: overlap,
    uniqueLost,
  }
}

export const isRedundant = (candidate: ReadonlySet<number>, cover: ReadonlySet<number>): boolean =>
  redundancyVerdict(candidate, cover).redundant

export interface RedundancyItem {
  readonly key: string
  readonly text: string
}

export interface Redundancy {
  readonly index: number
  readonly retainedIndex: number
  readonly jaccard: number
  readonly coverage: number
  readonly uniqueLost: number
}

export const findRedundant = (items: ReadonlyArray<RedundancyItem | undefined>): Redundancy[] => {
  const groups = new Map<string, number[]>()
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (item === undefined) continue
    const members = groups.get(item.key)
    if (members === undefined) groups.set(item.key, [i])
    else members.push(i)
  }

  const out: Redundancy[] = []
  for (const members of groups.values()) {
    if (members.length < 2) continue
    const window = members.length > MAX_GROUP_MEMBERS ? members.slice(-MAX_GROUP_MEMBERS) : members

    const sets = new Map<number, ReadonlySet<number>>()
    for (const index of window) {
      const { set, positions } = shingleProfile(items[index]!.text)
      if (set.size < MIN_SHINGLE_CARDINALITY) continue
      if (set.size < positions * MIN_SHINGLE_DENSITY) continue
      sets.set(index, set)
    }
    if (sets.size < 2) continue

    const marked = new Set<number>()
    for (let cover = window.length - 1; cover >= 1; cover--) {
      const retainedIndex = window[cover]!
      const retained = sets.get(retainedIndex)
      if (retained === undefined || marked.has(retainedIndex)) continue
      for (let position = cover - 1; position >= 0; position--) {
        const index = window[position]!
        if (marked.has(index)) continue
        const candidate = sets.get(index)
        if (candidate === undefined) continue
        const verdict = redundancyVerdict(candidate, retained)
        if (!verdict.redundant) continue
        marked.add(index)
        out.push({
          index,
          retainedIndex,
          jaccard: verdict.jaccard,
          coverage: verdict.coverage,
          uniqueLost: verdict.uniqueLost,
        })
      }
    }
  }
  out.sort((a, b) => a.index - b.index)
  return out
}
