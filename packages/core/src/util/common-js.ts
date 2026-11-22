export * as CommonJs from "./common-js"

export const interop = <T>(module: unknown): T => {
  const record = module as Record<string, unknown> | null | undefined
  const inner = record?.["default"]
  if (record === null || record === undefined) return module as T
  if (inner === null || (typeof inner !== "object" && typeof inner !== "function")) return module as T
  const view: Record<string, unknown> = {}
  for (const key of Object.keys(inner as object)) view[key] = (inner as Record<string, unknown>)[key]
  for (const key of Object.keys(record)) if (record[key] !== undefined) view[key] = record[key]
  return view as T
}

export const load = <T>(importer: () => Promise<T>): Promise<T> => importer().then((module) => interop<T>(module))
