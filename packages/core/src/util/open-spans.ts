export * as OpenSpans from "./open-spans"

import { Option, Tracer } from "effect"

export const MAX_TRACKED = 4_096
export const MAX_REPORTED = 48

interface Entry {
  readonly name: string
  readonly startedAt: number
  readonly parentID: string | undefined
}

const open = new Map<string, Entry>()

export const tracer: Tracer.Tracer = Tracer.make({
  span: (options) => {
    const span = new Tracer.NativeSpan(options)
    const id = span.spanId
    if (open.size >= MAX_TRACKED) open.delete(open.keys().next().value!)
    open.set(id, {
      name: options.name,
      startedAt: Date.now(),
      parentID: Option.isSome(options.parent) ? options.parent.value.spanId : undefined,
    })
    const end = span.end.bind(span)
    span.end = (endTime, exit) => {
      open.delete(id)
      end(endTime, exit)
    }
    return span
  },
})

export interface Report {
  readonly name: string
  readonly ageMs: number
  readonly path: string
}

const pathOfEntry = (entry: Entry): string => {
  const names = [entry.name]
  let parent = entry.parentID
  for (let depth = 0; parent !== undefined && depth < 24; depth++) {
    const next = open.get(parent)
    if (next === undefined) break
    names.unshift(next.name)
    parent = next.parentID
  }
  return names.join(" > ")
}

export const snapshot = (now = Date.now()): readonly Report[] => {
  const parents = new Set([...open.values()].flatMap((entry) => (entry.parentID === undefined ? [] : [entry.parentID])))
  return [...open.entries()]
    .filter(([id]) => !parents.has(id))
    .map(([, entry]) => ({ name: entry.name, ageMs: now - entry.startedAt, path: pathOfEntry(entry) }))
    .sort((a, b) => b.ageMs - a.ageMs)
    .slice(0, MAX_REPORTED)
}

export const count = (): number => open.size

export const pathOf = (spanID: string): string | undefined => {
  const entry = open.get(spanID)
  return entry === undefined ? undefined : pathOfEntry(entry)
}
