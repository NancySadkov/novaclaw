import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export function bundledToolRoot(
  tool: string,
  fromEnv: string | undefined,
  execPath: string = process.execPath,
): string | undefined {
  if (fromEnv) return fromEnv
  const beside = dirname(execPath)
  for (const candidate of [
    join(beside, "third-party", tool),
    join(beside, "..", "third-party", tool),
    join(beside, "resources", "third-party", tool),
  ]) {
    if (existsSync(candidate)) return candidate
  }
  if (
    process.platform === "win32" &&
    execPath === process.execPath &&
    import.meta.url.endsWith("/core/src/bundled-tool.ts")
  ) {
    const candidate = fileURLToPath(new URL(`../../desktop/resources/third-party/${tool}`, import.meta.url))
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

export function bundledToolFile(
  tool: string,
  file: string,
  fromEnv: string | undefined,
  execPath: string = process.execPath,
): string | undefined {
  if (fromEnv) return fromEnv
  const root = bundledToolRoot(tool, undefined, execPath)
  return root ? join(root, file) : undefined
}

export function bundledModulePath(specifier: string, execPath: string = process.execPath): string | undefined {
  const beside = dirname(execPath)
  for (const candidate of [join(beside, "node_modules", specifier), join(beside, "..", "node_modules", specifier)]) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}
