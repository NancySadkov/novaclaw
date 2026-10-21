import { createMemo, type Accessor } from "solid-js"

export interface StableRowsOptions<T> {
  readonly key: (item: T) => string
  readonly fields: (item: T) => unknown
  readonly project: (item: T) => T
}

export type SeenRows<T> = Map<string, { readonly fields: unknown; readonly item: T }>

export function stableRowsOf<T>(seen: SeenRows<T>, rows: readonly T[], options: StableRowsOptions<T>): readonly T[] {
  const next: T[] = []
  for (const row of rows) {
    const key = options.key(row)
    const fields = options.fields(row)
    const previous = seen.get(key)
    const item =
      previous !== undefined && sameFields(previous.fields, fields) ? previous.item : options.project(row)
    seen.set(key, { fields, item })
    next.push(item)
  }
  if (seen.size > next.length) {
    const live = new Set(next.map((item) => options.key(item)))
    for (const key of seen.keys()) if (!live.has(key)) seen.delete(key)
  }
  return next
}

export function stableRows<T>(
  source: Accessor<readonly T[] | undefined>,
  options: StableRowsOptions<T>,
): Accessor<readonly T[]> {
  const seen: SeenRows<T> = new Map()
  return createMemo(() => stableRowsOf(seen, source() ?? [], options))
}

const sameFields = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) =>
    Object.is((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
  )
}
