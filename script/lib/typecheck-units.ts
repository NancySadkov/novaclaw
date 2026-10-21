import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

export const TYPECHECK_PREFIX = "typecheck:"

const HEAVYWEIGHTS: ReadonlySet<string> = new Set(["novaclaw"])

export type TypecheckUnit = {
  readonly name: string
  readonly dir: string
  readonly script: string
}

type PackageJson = {
  readonly name?: unknown
  readonly scripts?: Readonly<Record<string, unknown>>
  readonly workspaces?: unknown
}

const readPackageJson = (file: string): PackageJson => JSON.parse(readFileSync(file, "utf8")) as PackageJson

function workspacePatterns(root: string): string[] {
  const workspaces: unknown = readPackageJson(join(root, "package.json")).workspaces
  const raw = Array.isArray(workspaces)
    ? workspaces
    : typeof workspaces === "object" && workspaces !== null && "packages" in workspaces
      ? workspaces.packages
      : undefined
  if (!Array.isArray(raw) || raw.length === 0)
    throw new Error(`${join(root, "package.json")} declares no workspace packages — cannot discover typecheck units`)
  return raw.map(String)
}

export function workspacePackageDirs(root: string): string[] {
  const dirs: string[] = []
  for (const pattern of workspacePatterns(root)) {
    const normalized = pattern.replaceAll("\\", "/").replace(/\/+$/, "")
    if (!normalized.includes("*")) {
      dirs.push(normalized)
      continue
    }
    const parent = normalized.slice(0, -2)
    if (!normalized.endsWith("/*") || parent.includes("*"))
      throw new Error(
        `unsupported workspace pattern ${JSON.stringify(pattern)} — script/lib/typecheck-units.ts understands ` +
          `a literal path or a single trailing "/*". Teach it the new shape rather than leaving those packages ` +
          `out of the typecheck phase.`,
      )
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true }))
      if (entry.isDirectory()) dirs.push(`${parent}/${entry.name}`)
  }
  return [...new Set(dirs)].filter((dir) => existsSync(join(root, dir, "package.json"))).sort()
}

const shortName = (packageName: string) =>
  packageName.startsWith("@") ? packageName.slice(packageName.indexOf("/") + 1) : packageName

export function typecheckUnits(root: string): TypecheckUnit[] {
  const units: TypecheckUnit[] = []
  const seen = new Map<string, string>()
  for (const dir of workspacePackageDirs(root)) {
    const manifest = readPackageJson(join(root, dir, "package.json"))
    const script = manifest.scripts?.typecheck
    if (typeof script !== "string" || script.trim() === "") continue
    if (typeof manifest.name !== "string" || manifest.name.trim() === "")
      throw new Error(`${dir}/package.json declares a typecheck script but no name — cannot name its run unit`)
    const short = shortName(manifest.name)
    const collision = seen.get(short)
    if (collision !== undefined)
      throw new Error(
        `two workspace packages resolve to the run-unit name ${TYPECHECK_PREFIX}${short}: ${collision} and ${dir}. ` +
          `Run-unit names must be unique or --only= and the baseline ledgers address the wrong one.`,
      )
    seen.set(short, dir)
    units.push({ name: `${TYPECHECK_PREFIX}${short}`, dir, script })
  }
  const heavy = (unit: TypecheckUnit) => (HEAVYWEIGHTS.has(unit.name.slice(TYPECHECK_PREFIX.length)) ? 1 : 0)
  return units.sort((a, b) => heavy(a) - heavy(b) || a.name.localeCompare(b.name))
}
