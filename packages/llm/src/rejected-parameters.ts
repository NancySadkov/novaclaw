export * as RejectedParameters from "./rejected-parameters"

import { isReasoningEffortUnsupported } from "./provider-error"

export const canonical = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "")

export const MAX_PER_MODEL = 16

const ESSENTIAL = new Set(
  ["model", "messages", "input", "contents", "system", "system_instruction", "instructions", "prompt", "stream"].map(
    canonical,
  ),
)

export const isEssential = (name: string): boolean => ESSENTIAL.has(canonical(name))

const CANDIDATE_PATTERNS: readonly RegExp[] = [
  /"param"\s*:\s*"([^"]+)"/gi,
  /unrecognized request argument supplied:?\s*["']?([A-Za-z0-9_.-]+)/gi,
  /(?:unknown|unsupported|unexpected|invalid)\s+(?:field|parameter|argument)\s*["']?([A-Za-z0-9_.-]+)/gi,
  /do(?:es)? not (?:accept|support)\s+["']?([A-Za-z0-9_.-]+)/gi,
]

const NAMED_BEFORE_REFUSAL =
  /((?:[A-Za-z0-9_.-]+\s*(?:,|\band\b|\bor\b)\s*)*[A-Za-z0-9_.-]+)\s+(?:sampling\s+|request\s+)?(parameters?\s+|arguments?\s+|fields?\s+)?(?:is|are)\s+not\s+(?:yet\s+)?supported/gi

const LIST_SEPARATOR = /\s*(?:,|\band\b|\bor\b)\s*/i

const FIELD_SHAPED = /[_.-]/

const namedBeforeRefusal = (message: string): readonly string[] =>
  [...message.matchAll(NAMED_BEFORE_REFUSAL)].flatMap((match) => {
    const names = match[1]!.split(LIST_SEPARATOR).filter((name) => name.length > 0)
    const declaredParameters = match[2] !== undefined
    return names.filter((name) => declaredParameters || FIELD_SHAPED.test(name))
  })

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_.-]*$/

const MAX_NAME_CHARS = 64

const REFUSAL =
  /unsupported|not (yet )?support|unknown (field|parameter|argument)|unrecognized|unexpected|invalid (field|parameter|argument)|do(es)? not accept/

export const refuses = (message: string, parameter: string): boolean => {
  const text = message.toLowerCase()
  return text.includes(parameter.toLowerCase()) && REFUSAL.test(text)
}

const isFragment = (message: string, end: number): boolean => {
  if (end >= message.length) return false
  if (!/\s/.test(message[end]!)) return false
  return /^\s+[A-Za-z0-9_.-]/.test(message.slice(end))
}

export const detect = (message: string): readonly string[] => {
  if (isReasoningEffortUnsupported(message)) return []
  const found = new Set<string>()
  const admit = (raw: string | undefined) => {
    const name = raw?.trim()
    if (name === undefined || name.length === 0 || name.length > MAX_NAME_CHARS) return
    if (!IDENTIFIER.test(name)) return
    if (!refuses(message, name)) return
    if (isEssential(name)) return
    found.add(canonical(name))
  }
  for (const pattern of CANDIDATE_PATTERNS) {
    for (const match of message.matchAll(pattern)) {
      if (isFragment(message, (match.index ?? 0) + match[0].length)) continue
      admit(match[1])
    }
  }
  for (const name of namedBeforeRefusal(message)) admit(name)
  return [...found]
}

type ModelKey = { readonly provider: string; readonly id: string }

const keyOf = (model: ModelKey) => `${model.provider}/${model.id}`

const learned = new Map<string, ReadonlySet<string>>()

export type Listener = (model: ModelKey, parameters: readonly string[]) => void

const listeners = new Set<Listener>()

export const onLearned = (listener: Listener): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const learn = (model: ModelKey, parameters: readonly string[]): readonly string[] => {
  const key = keyOf(model)
  const known = learned.get(key) ?? new Set<string>()
  const added = [...new Set(parameters.map(canonical))].filter((name) => !known.has(name) && !isEssential(name))
  if (added.length === 0 || known.size + added.length > MAX_PER_MODEL) return []
  learned.set(key, new Set([...known, ...added]))
  for (const listener of listeners) {
    try {
      listener(model, added)
    } catch {}
  }
  return added
}

export const rejectedFor = (model: ModelKey & { readonly compatibility?: { readonly rejectedParameters?: readonly string[] } }): ReadonlySet<string> => {
  const declared = model.compatibility?.rejectedParameters ?? []
  const here = learned.get(keyOf(model))
  if (declared.length === 0) return here ?? EMPTY
  return new Set([...declared.map(canonical), ...(here ?? [])])
}

const EMPTY: ReadonlySet<string> = new Set()

export const strip = (
  body: Record<string, unknown>,
  rejected: ReadonlySet<string>,
): { readonly body: Record<string, unknown>; readonly removed: readonly string[] } => {
  if (rejected.size === 0) return { body, removed: [] }
  const removed: string[] = []
  const next: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(body)) {
    if (rejected.has(canonical(key)) && !isEssential(key)) {
      removed.push(key)
      continue
    }
    next[key] = value
  }
  return removed.length === 0 ? { body, removed } : { body: next, removed }
}

export const clear = (): void => learned.clear()
