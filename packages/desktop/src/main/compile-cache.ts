import module from "node:module"

export type CompileCacheResult =
  | { readonly enabled: true; readonly directory?: string }
  | { readonly enabled: false; readonly reason: string }

export function enableCompileCache(): CompileCacheResult {
  if (typeof module.enableCompileCache !== "function")
    return { enabled: false, reason: "node runtime has no compile cache" }
  try {
    const result = module.enableCompileCache()
    if (result === undefined || typeof result !== "object")
      return { enabled: false, reason: "runtime provides no compile cache (bun stubs the API)" }
    const status = module.constants?.compileCacheStatus
    if (result.status === status?.ENABLED || result.status === status?.ALREADY_ENABLED)
      return result.directory === undefined ? { enabled: true } : { enabled: true, directory: result.directory }
    if (result.status === status?.DISABLED)
      return { enabled: false, reason: "compile cache disabled by the environment" }
    return { enabled: false, reason: result.message ?? `compile cache not enabled (status ${result.status})` }
  } catch (error) {
    return { enabled: false, reason: error instanceof Error ? error.message : String(error) }
  }
}
