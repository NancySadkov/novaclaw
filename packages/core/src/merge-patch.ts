export * as MergePatch from "./merge-patch"


export type Path = ReadonlyArray<string>

export const showPath = (path: Path): string => path.map((segment) => JSON.stringify(segment)).join(" → ")

export function removeAt(base: unknown, path: Path): { readonly value: unknown } | undefined {
  if (path.length === 0) return undefined
  if (!isPlainObject(base)) return undefined
  const [head, ...rest] = path as [string, ...string[]]
  if (!Object.prototype.hasOwnProperty.call(base, head)) return undefined
  if (rest.length === 0) {
    const next: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(base)) if (key !== head) next[key] = value
    return { value: next }
  }
  const inner = removeAt((base as Record<string, unknown>)[head], rest)
  if (inner === undefined) return undefined
  return { value: { ...(base as Record<string, unknown>), [head]: inner.value } }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function mergePatch(base: unknown, patch: unknown): unknown {
  if (patch === undefined) return base
  if (
    base === null ||
    patch === null ||
    typeof base !== "object" ||
    typeof patch !== "object" ||
    Array.isArray(base) ||
    Array.isArray(patch)
  ) {
    return patch
  }
  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    result[key] = key in result ? mergePatch(result[key], value) : value
  }
  return result
}
