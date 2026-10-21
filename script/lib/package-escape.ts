import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"

export type Escape = { readonly line: number; readonly target: string }

const SELF_DIR =
  /^(?:import\.meta\.dir(?:name)?|__dirname|(?:path\.)?dirname\(fileURLToPath\(import\.meta\.url\)\)|fileURLToPath\(new URL\(["']\.\/?["'],\s*import\.meta\.url\)\))$/
const DEFINITION = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(.+)$/
const PATH_CALL =
  /(?:path\.(?:posix\.)?|\b)(?:resolve|join)\(\s*([A-Za-z_$][\w$.]*(?:\([^()]*(?:\([^()]*\))?[^()]*\))?)\s*((?:,\s*(?:"[^"]*"|'[^']*'|`[^`$]*`)\s*)*)/g
const URL_CALL = /new URL\(\s*(?:"([^"]*)"|'([^']*)'|`([^`$]*)[`$])\s*,\s*import\.meta\.url\s*\)/g
const TOPLEVEL = /rev-parse["',\s]+--show-toplevel/
const RELATIVE_LITERAL = /"(\.\.\/[^"]*)"|'(\.\.\/[^']*)'|`(\.\.\/[^`$]*)/g
const MODULE_REFERENCE = /^\s*(?:import|export)\b|\bfrom\s+["']|\bimport\(|\brequire\(|\bmock\.module\(/
const SKIPPED_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", "gen", "tmp", "coverage", ".ts-dist"])

const literals = (list: string): string[] =>
  [...list.matchAll(/"([^"]*)"|'([^']*)'|`([^`$]*)`/g)].map((match) => match[1] ?? match[2] ?? match[3] ?? "")

const join = (from: string, ...segments: string[]) => path.posix.normalize(path.posix.join(from, ...segments))

const inside = (root: string, target: string) => target === root || target.startsWith(`${root}/`)

export function escapes(
  source: string,
  file: string,
  packageRoot: string,
  exists: (target: string) => boolean = () => true,
): Escape[] {
  const fileDir = path.posix.dirname(file)
  const known = new Map<string, string>()
  const found: Escape[] = []
  const base = (expression: string) => (SELF_DIR.test(expression.trim()) ? fileDir : known.get(expression.trim()))
  source.split(/\r?\n/).forEach((text, index) => {
    const targets: string[] = []
    for (const match of text.matchAll(PATH_CALL)) {
      const from = base(match[1]!)
      if (from !== undefined) targets.push(join(from, ...literals(match[2] ?? "")))
    }
    for (const match of text.matchAll(URL_CALL)) targets.push(join(fileDir, match[1] ?? match[2] ?? match[3] ?? ""))
    if (TOPLEVEL.test(text)) targets.push(".")
    if (!MODULE_REFERENCE.test(text))
      for (const match of text.matchAll(RELATIVE_LITERAL)) {
        const target = join(fileDir, match[1] ?? match[2] ?? match[3] ?? "")
        if (exists(target)) targets.push(target)
      }
    const definition = DEFINITION.exec(text)
    if (definition) {
      const value = definition[2]!.trim().replace(/;$/, "")
      if (SELF_DIR.test(value)) known.set(definition[1]!, fileDir)
      else if (targets.length > 0) known.set(definition[1]!, targets[0]!)
    }
    const outside = targets.find((target) => !inside(packageRoot, target))
    if (outside !== undefined) found.push({ line: index + 1, target: outside })
  })
  return found
}

export function packageRootOf(repoRoot: string, file: string): string {
  let dir = path.posix.dirname(file)
  while (dir !== "." && !existsSync(path.join(repoRoot, dir, "package.json"))) dir = path.posix.dirname(dir)
  return dir
}

export function testFiles(repoRoot: string, dirs: readonly string[]): string[] {
  const found = new Set<string>()
  const walk = (relative: string) => {
    let entries
    try {
      entries = readdirSync(path.join(repoRoot, relative), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const next = `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) walk(next)
      } else if (/\.test\.tsx?$/.test(entry.name)) found.add(next)
    }
  }
  for (const dir of dirs) walk(dir.replaceAll("\\", "/").replace(/\/+$/, ""))
  return [...found].sort()
}

export function scan(repoRoot: string, dirs: readonly string[]): Map<string, Escape[]> {
  const result = new Map<string, Escape[]>()
  for (const file of testFiles(repoRoot, dirs)) {
    const found = escapes(
      readFileSync(path.join(repoRoot, file), "utf8"),
      file,
      packageRootOf(repoRoot, file),
      (target) => existsSync(path.join(repoRoot, target)),
    )
    if (found.length > 0) result.set(file, found)
  }
  return result
}
