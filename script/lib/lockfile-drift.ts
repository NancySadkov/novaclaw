import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const DEPENDENCY_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const
const ROOT_ONLY_SECTIONS = ["patchedDependencies", "overrides"] as const

type Json = Record<string, unknown>

const readJson = (path: string): Json => JSON.parse(readFileSync(path, "utf8")) as Json

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return JSON.stringify([...value].map(String).sort())
  if (value === undefined || value === null) return "{}"
  return JSON.stringify(Object.fromEntries(Object.entries(value as Json).sort(([a], [b]) => a.localeCompare(b))))
}

const differences = (where: string, manifest: unknown, lock: unknown): string[] => {
  const declared = (manifest ?? {}) as Json
  const locked = (lock ?? {}) as Json
  const names = [...new Set([...Object.keys(declared), ...Object.keys(locked)])].sort()
  return names
    .filter((name) => JSON.stringify(declared[name]) !== JSON.stringify(locked[name]))
    .map(
      (name) =>
        `${where} ${name}: manifest ${JSON.stringify(declared[name]) ?? "absent"}, bun.lock ${JSON.stringify(locked[name]) ?? "absent"}`,
    )
}

export function workspaceDirs(root: string): string[] {
  const patterns = ((readJson(join(root, "package.json")).workspaces as Json | undefined)?.packages ?? []) as string[]
  const dirs = new Set<string>([""])
  for (const pattern of patterns)
    for (const manifest of new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root, onlyFiles: true }))
      dirs.add(manifest.replaceAll("\\", "/").replace(/\/?package\.json$/, ""))
  return [...dirs].sort()
}

export function lockfileDrift(root: string, lockText: string): string[] {
  const lock = Bun.JSONC.parse(lockText) as Json
  const lockWorkspaces = (lock.workspaces ?? {}) as Record<string, Json>
  const dirs = workspaceDirs(root)
  const drift: string[] = []
  for (const dir of dirs) {
    const where = dir === "" ? "(root)" : dir
    const entry = lockWorkspaces[dir]
    if (entry === undefined) {
      drift.push(`${where}: a workspace manifest bun.lock does not list`)
      continue
    }
    const manifest = readJson(join(root, dir, "package.json"))
    for (const section of DEPENDENCY_SECTIONS)
      drift.push(...differences(`${where} ${section}`, manifest[section], entry[section]))
  }
  for (const dir of Object.keys(lockWorkspaces))
    if (!dirs.includes(dir) && !existsSync(join(root, dir, "package.json")))
      drift.push(`${dir === "" ? "(root)" : dir}: bun.lock lists a workspace that has no manifest`)
  const rootManifest = readJson(join(root, "package.json"))
  for (const section of ROOT_ONLY_SECTIONS)
    drift.push(...differences(`(root) ${section}`, rootManifest[section], lock[section]))
  drift.push(...differences("(root) catalog", (rootManifest.workspaces as Json | undefined)?.catalog, lock.catalog))
  if (canonical(rootManifest.trustedDependencies) !== canonical(lock.trustedDependencies))
    drift.push(
      `(root) trustedDependencies: manifest ${canonical(rootManifest.trustedDependencies)}, bun.lock ${canonical(lock.trustedDependencies)}`,
    )
  return drift
}
