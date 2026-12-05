export * as TaskConstraint from "./task-constraint"

import { Directory } from "../../util/directory"
import { Effect } from "effect"
import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import type { JhBasicTools } from "../../jh/tools-basic"

type Loader = "js" | "jsx" | "ts" | "tsx"

const LOADERS = new Map<string, Loader>([
  [".js", "js"],
  [".mjs", "js"],
  [".cjs", "js"],
  [".jsx", "jsx"],
  [".ts", "ts"],
  [".mts", "ts"],
  [".cts", "ts"],
  [".tsx", "tsx"],
])

const WRITE_TOOLS = new Set(["write_file", "append_file", "edit_file", "replace_lines"])
const SKIP_DIRS = new Set([".git", "node_modules"])

export function requestsCommentOnly(task: string): boolean {
  return (
    /\b(?:do not|don't|must not)\s+(?:change|modify|alter)\s+(?:any\s+)?(?:logic|behavio(?:u)?r|functionality)\b/i.test(
      task,
    ) ||
    /\bwithout\s+(?:changing|modifying|altering)\s+(?:any\s+)?(?:logic|behavio(?:u)?r|functionality)\b/i.test(task) ||
    /\b(?:comments?|documentation|jsdoc)\s+only\b/i.test(task)
  )
}

export function executableSignature(filename: string, source: string): string | undefined {
  const loader = LOADERS.get(path.extname(filename).toLowerCase())
  if (loader === undefined) return undefined
  try {
    if (typeof Bun !== "undefined") return new Bun.Transpiler({ loader }).transformSync(source)

    const nodeModule = createRequire(import.meta.url)("node:module") as {
      stripTypeScriptTypes(input: string, options: { mode: "transform" }): string
    }
    return nodeModule.stripTypeScriptTypes(source, { mode: "transform" })
  } catch {
    return undefined
  }
}

interface Entry {
  readonly signature: string | undefined
  allowedSource: string
}

export interface CommentOnlyGuard {
  readonly cwd: string
  readonly entries: Map<string, Entry>
}

const relative = (cwd: string, target: string): string | undefined => {
  const root = path.resolve(cwd)
  const absolute = path.resolve(cwd, target)
  if (absolute !== root && !absolute.startsWith(root + path.sep)) return undefined
  return path.relative(root, absolute).split(path.sep).join("/")
}

const visit = (cwd: string, dir: string, entries: Map<string, Entry>): void => {
  let children: fs.Dirent[]
  try {
    children = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const child of children) {
    if (child.isSymbolicLink()) continue
    const absolute = path.join(dir, child.name)
    if (child.isDirectory()) {
      if (!SKIP_DIRS.has(child.name)) visit(cwd, absolute, entries)
      continue
    }
    if (!child.isFile() || !LOADERS.has(path.extname(child.name).toLowerCase())) continue
    try {
      const source = fs.readFileSync(absolute, "utf8")
      const signature = executableSignature(child.name, source)
      const rel = relative(cwd, absolute)
      if (rel !== undefined) entries.set(rel, { signature, allowedSource: source })
    } catch {}
  }
}

export function capture(task: string, cwd: string): CommentOnlyGuard | undefined {
  if (!requestsCommentOnly(task)) return undefined
  const entries = new Map<string, Entry>()
  visit(cwd, cwd, entries)
  return { cwd: path.resolve(cwd), entries }
}

const restore = (guard: CommentOnlyGuard, rel: string, entry: Entry | undefined): void => {
  const absolute = path.join(guard.cwd, rel)
  if (entry === undefined) {
    try {
      fs.rmSync(absolute, { force: true })
    } catch {}
    return
  }
  Directory.ensureSync(path.dirname(absolute))
  fs.writeFileSync(absolute, entry.allowedSource, "utf8")
}

const inspect = (guard: CommentOnlyGuard, paths: ReadonlySet<string>): ReadonlyArray<string> => {
  const violations: string[] = []
  for (const rel of paths) {
    const entry = guard.entries.get(rel)
    const absolute = path.join(guard.cwd, rel)
    let source: string | undefined
    try {
      source = fs.readFileSync(absolute, "utf8")
    } catch {}
    const signature = source === undefined ? undefined : executableSignature(rel, source)
    const changed =
      entry === undefined ||
      source === undefined ||
      (entry.signature === undefined ? source !== entry.allowedSource : signature !== entry.signature)
    if (changed) {
      violations.push(rel)
      restore(guard, rel, entry)
      continue
    }
    entry.allowedSource = source as string
  }
  return violations
}

export function guardingExecutor(
  inner: JhBasicTools.Executor,
  guard: CommentOnlyGuard | undefined,
): JhBasicTools.Executor {
  if (guard === undefined) return inner
  return {
    run: (input) =>
      inner.run(input).pipe(
        Effect.map((observation) => {
          const paths = new Set<string>()
          if (input.tool === "run") {
            for (const rel of guard.entries.keys()) paths.add(rel)
            const current = new Map<string, Entry>()
            visit(guard.cwd, guard.cwd, current)
            for (const rel of current.keys()) paths.add(rel)
          } else if (WRITE_TOOLS.has(input.tool) && typeof input.args.path === "string") {
            const rel = relative(guard.cwd, input.args.path)
            if (rel !== undefined && LOADERS.has(path.extname(rel).toLowerCase())) paths.add(rel)
          }
          if (paths.size === 0) return observation
          const violations = inspect(guard, paths)
          if (violations.length === 0) return observation
          return {
            ok: false,
            output: `comment-only constraint refused and restored executable changes in: ${violations.join(", ")}. Add documentation without changing logic.`,
            artifacts: new Map(),
          }
        }),
      ),
  }
}
