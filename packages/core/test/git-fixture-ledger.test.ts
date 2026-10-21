import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"


const ROOT = path.resolve(import.meta.dir, "..", "..", "..")

const SCAN_ROOT = "packages/core/test"

const SKIP_DIRS = new Set(["node_modules", "dist", "out", "build", "coverage", ".git", ".turbo"])

const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"]

const SELF = "packages/core/test/git-fixture-ledger.test.ts"

interface Source {
  readonly name: string
  readonly text: string
}


function collect(dir: string, out: Source[]): Source[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      collect(full, out)
      continue
    }
    if (!entry.isFile()) continue
    if (entry.name.endsWith(".d.ts")) continue
    if (!EXTENSIONS.some((ext) => entry.name.endsWith(ext))) continue
    const name = path.relative(ROOT, full).replaceAll("\\", "/")
    if (name === SELF) continue
    out.push({ name, text: stripComments(fs.readFileSync(full, "utf8")) })
  }
  return out
}

const sources = collect(path.join(ROOT, SCAN_ROOT), [])

const SHAPES: ReadonlyArray<{ readonly what: string; readonly re: RegExp }> = [
  {
    what: "a hand-rolled `git init`",
    re: /\bgit\s+init\b|\bgit\(\s*[^)]*?["']init["']|["']git["']\s*,\s*\[\s*["']init["']/,
  },
  { what: "the `user.email` / `user.name` fixture identity ritual", re: /\buser\.(?:email|name)\b/ },
]

const shapesIn = (text: string): string[] => SHAPES.filter((shape) => shape.re.test(text)).map((shape) => shape.what)

const REUSE_MARKERS = ["templates.get(", "templates.set(", "fs.cp("] as const

const missingReuseMarkers = (text: string): string[] => REUSE_MARKERS.filter((marker) => !text.includes(marker))

const LEDGER = new Map<string, string>([
  [
    "packages/core/test/fixture/git.ts",
    "THE fixture. Builds each distinct repository shape ONCE per process (memoized on a digest of " +
      "its recipe, so two callers cannot silently share one repo) and hands out `fs.cp` copies. " +
      "`repo()` covers the plain-checkout shape, `gitRemote()`/`withRemote()` the bare-origin + " +
      "pushed-source shape.",
  ],
  [
    "packages/core/test/ripgrep.test.ts",
    "One `Bun.$\\`git init -q\\`` with no commit and no identity — it only needs a `.git` dir so " +
      "ripgrep honours `.gitignore`. ONE bare init in the whole file, and it is the cheapest form " +
      "of it (no identity config, no commit), so collapsing it would trade a single git process for " +
      "a template copy and buy nothing measurable. Deliberate keep, not a backlog item.",
  ],
])

const COLLAPSED: ReadonlyArray<readonly [string, RegExp]> = [
  ["packages/core/test/snapshot.test.ts", /\brepo\(/],
  ["packages/core/test/git.test.ts", /\brepo\(/],
  ["packages/core/test/git.test.ts", /\bwithRemote\(/],
  ["packages/core/test/repository-cache.test.ts", /\bwithRemote\(/],
  ["packages/core/test/move-session.test.ts", /\brepo\(/],
  ["packages/core/test/project.test.ts", /\brepo\(/],
  ["packages/core/test/filesystem/watcher.test.ts", /\brepo\(/],
]

describe("the sweep", () => {
  test("actually has the test tree to look at", () => {
    expect(sources.length).toBeGreaterThan(50)
  })

  test("reaches every file that has ever hand-rolled a fixture repository", () => {
    const names = new Set(sources.map((file) => file.name))
    for (const name of [
      "packages/core/test/fixture/git.ts",
      "packages/core/test/snapshot.test.ts",
      "packages/core/test/git.test.ts",
      "packages/core/test/move-session.test.ts",
      "packages/core/test/repository-cache.test.ts",
      "packages/core/test/project.test.ts",
      "packages/core/test/filesystem/watcher.test.ts",
      "packages/core/test/ripgrep.test.ts",
    ])
      expect(names, `${name} is not in the sweep`).toContain(name)
  })
})

describe("a fixture git repository is built once and copied", () => {
  test("no unledgered test builds one by hand", () => {
    const offenders = sources
      .filter((file) => !LEDGER.has(file.name))
      .flatMap((file) => {
        const found = shapesIn(file.text)
        return found.length === 0 ? [] : [`${file.name} → ${found.join(", ")}`]
      })
      .sort()
    expect(offenders).toEqual([])
  })

  test("the ledger can only SHRINK — a fixed or vanished entry must be deleted from it", () => {
    const stale: string[] = []
    for (const name of LEDGER.keys()) {
      const file = sources.find((item) => item.name === name)
      if (file === undefined) {
        stale.push(`${name} (no longer exists — drop the ledger entry)`)
        continue
      }
      if (shapesIn(file.text).length === 0)
        stale.push(`${name} (no longer builds a repository by hand — drop the ledger entry)`)
    }
    expect(stale).toEqual([])
  })

  test("the fixture the ledger points at still MEMOIZES and COPIES", () => {
    const fixture = sources.find((file) => file.name === "packages/core/test/fixture/git.ts")
    expect(fixture, "packages/core/test/fixture/git.ts vanished from the sweep").toBeDefined()
    expect(missingReuseMarkers(fixture!.text), "fixture/git.ts no longer memoizes + copies").toEqual([])
    for (const marker of [
      "export async function repo",
      "export async function gitRemote",
      "export function withRemote",
    ])
      expect(fixture!.text, `fixture/git.ts no longer exports ${marker}`).toContain(marker)
  })

  test("every suite this unit collapsed still takes its repository from the fixture", () => {
    const regressed: string[] = []
    for (const [name, expected] of COLLAPSED) {
      const file = sources.find((item) => item.name === name)
      if (file === undefined) {
        regressed.push(`${name} (missing from the sweep)`)
        continue
      }
      if (!expected.test(file.text)) regressed.push(`${name} (no longer calls ${String(expected)})`)
      if (!/from "\.{1,2}\/fixture\/git"/.test(file.text)) regressed.push(`${name} (no longer imports ./fixture/git)`)
    }
    expect(regressed).toEqual([])
  })
})

describe("the guard actually bites (negative control)", () => {
  test("each shape matches the copy it was written for", () => {
    expect(shapesIn("await $`git init`.cwd(project).quiet()")).toContain("a hand-rolled `git init`")
    expect(shapesIn("yield* Effect.promise(() => Bun.$`git init -q ${tmp.path}`)")).toContain(
      "a hand-rolled `git init`",
    )
    expect(shapesIn(`await git(root, "init", "--bare", origin)`)).toContain("a hand-rolled `git init`")
    expect(shapesIn(`await exec("git", ["init"], { cwd })`)).toContain("a hand-rolled `git init`")
    expect(shapesIn("await $`git config user.email test@novaclaw.test`.cwd(dir).quiet()")).toContain(
      "the `user.email` / `user.name` fixture identity ritual",
    )
    expect(shapesIn(`await git(directory, "config", "user.name", "Test")`)).toContain(
      "the `user.email` / `user.name` fixture identity ritual",
    )
  })

  test("it does NOT fire on the collapsed form, on scenario git, or on prose about it", () => {
    expect(shapesIn(`await repo(project, { "tracked.txt": "one\\n" })`)).toEqual([])
    expect(shapesIn(`withRemote((fixture) => Effect.gen(function* () {}))`)).toEqual([])
    expect(shapesIn(`await git(project, "worktree", "add", "--detach", linked, "HEAD")`)).toEqual([])
    expect(shapesIn(`await git(source, "add", "packages/staged.txt")`)).toEqual([])
    expect(shapesIn(`await gitText(source, "status", "--porcelain")`)).toEqual([])
    expect(shapesIn(`await git(source, "commit", "-m", "initial")`)).toEqual([])
    expect(shapesIn(`const user = { name: "Test" }`)).toEqual([])
    expect(shapesIn(stripComments("// this used to run git init and git config user.email\nconst x = 1"))).toEqual([])
  })

  test("an unledgered offender is what the sweep reports", () => {
    const synthetic: Source = {
      name: "packages/core/test/rogue.test.ts",
      text: "await $`git init`.cwd(dir).quiet()\nawait $`git config user.email test@novaclaw.test`.cwd(dir).quiet()",
    }
    const offenders = [synthetic]
      .filter((file) => !LEDGER.has(file.name))
      .flatMap((file) => {
        const found = shapesIn(file.text)
        return found.length === 0 ? [] : [`${file.name} → ${found.join(", ")}`]
      })
    expect(offenders).toEqual([
      "packages/core/test/rogue.test.ts → a hand-rolled `git init`, the `user.email` / `user.name` fixture identity ritual",
    ])
  })

  test("a fixture that stopped memoizing is what the reuse pin reports", () => {
    const regressed = `export async function repo(destination: string) {
      await git(destination, "init")
      return destination
    }`
    expect(missingReuseMarkers(regressed)).toEqual(["templates.get(", "templates.set(", "fs.cp("])
    const fixture = sources.find((file) => file.name === "packages/core/test/fixture/git.ts")
    expect(missingReuseMarkers(fixture!.text)).toEqual([])
  })
})
