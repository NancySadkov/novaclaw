import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "@novaclaw/core/test/source-scan"


const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..")

const SCAN_ROOT = "packages/novaclaw/test"

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  "build",
  "coverage",
  ".git",
  ".turbo",
  "fixtures",
  "snapshots",
])

const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"]

const SELF = "packages/novaclaw/test/fixture/git-fixture-ledger.test.ts"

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
    re: /\bgit\s+init(?![.\w])|\bgit\(\s*[^)]*?["']init["']|["']git["']\s*,\s*\[\s*["']init["']|gitExec\([^)]*?["']init["']/,
  },
  { what: "the `user.email` / `user.name` fixture identity ritual", re: /\buser\.(?:email|name)\b/ },
]

const shapesIn = (text: string): string[] => SHAPES.filter((shape) => shape.re.test(text)).map((shape) => shape.what)

const LEDGER = new Map<string, string>([
  [
    "packages/novaclaw/test/fixture/fixture.ts",
    "THE fixture. Runs `git init` + the identity config ONCE per process into a PID-named template " +
      "under os.tmpdir(), and hands out `fs.cp` copies. Both `tmpdir()` and `tmpdirScoped()` go " +
      "through the single `provisionGit()`, pinned below.",
  ],
  [
    "packages/novaclaw/test/fixture/fixture.test.ts",
    "READS `git config user.email` back out of a provisioned directory to prove the copy carries " +
      "the identity. It asserts the ritual; it does not perform one. The shape cannot tell a read " +
      "from a write, and narrowing it to try would weaken the sweep everywhere else.",
  ],
])

const REUSE_MARKERS = ["gitTemplate ??=", "fs.cp(", "preserveTimestamps: true"] as const

const missingReuseMarkers = (text: string): string[] => REUSE_MARKERS.filter((marker) => !text.includes(marker))

const bodyOf = (text: string, start: RegExp, end: RegExp): string | undefined => {
  const from = text.search(start)
  if (from === -1) return undefined
  const rest = text.slice(from + 1)
  const to = rest.search(end)
  return to === -1 ? undefined : rest.slice(0, to)
}

const ENTRY_POINTS: ReadonlyArray<readonly [string, RegExp, RegExp]> = [
  ["tmpdir", /export async function tmpdir</, /export function tmpdirScoped</],
  ["tmpdirScoped", /export function tmpdirScoped</, /export const provideInstance\b/],
]

const entryPointsMissingProvision = (text: string): string[] =>
  ENTRY_POINTS.flatMap(([name, start, end]) => {
    const body = bodyOf(text, start, end)
    if (body === undefined) return [`${name} (could not be located in fixture.ts — update this guard)`]
    return body.includes("provisionGit(") ? [] : [`${name} (no longer calls provisionGit)`]
  })

describe("the sweep", () => {
  test("actually has the test tree to look at", () => {
    expect(sources.length).toBeGreaterThan(100)
  })

  test("reaches the files that do, or nearly do, build a fixture repository by hand", () => {
    const names = new Set(sources.map((file) => file.name))
    for (const name of [
      "packages/novaclaw/test/fixture/fixture.ts",
      "packages/novaclaw/test/fixture/fixture.test.ts",
      "packages/novaclaw/test/project/worktree-remove.test.ts",
      "packages/novaclaw/test/git/git.test.ts",
      "packages/novaclaw/test/effect/instance-state.test.ts",
      // `project-copy.test.ts` was an anchor here until 2026-08-06, when it was DELETED — it drove
      // `/project/{id}` routes the T2/T3 project-entity kill removed. An anchor leaves this list only
      // when its file leaves the tree; never drop one to green a red run.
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
    const fixture = sources.find((file) => file.name === "packages/novaclaw/test/fixture/fixture.ts")
    expect(fixture, "packages/novaclaw/test/fixture/fixture.ts vanished from the sweep").toBeDefined()
    expect(missingReuseMarkers(fixture!.text), "fixture.ts no longer memoizes + copies").toEqual([])
  })

  test("BOTH entry points provision git through the one shared function", () => {
    const fixture = sources.find((file) => file.name === "packages/novaclaw/test/fixture/fixture.ts")
    expect(entryPointsMissingProvision(fixture!.text)).toEqual([])
    expect(fixture!.text.match(/\bgit\s+init(?![.\w])|["']init["']/g) ?? []).toHaveLength(1)
  })
})

describe("the guard actually bites (negative control)", () => {
  test("each shape matches the copy it was written for", () => {
    expect(shapesIn("await $`git init`.cwd(dirpath).quiet()")).toContain("a hand-rolled `git init`")
    expect(shapesIn("yield* Effect.promise(() => Bun.$`git init -q ${tmp.path}`)")).toContain(
      "a hand-rolled `git init`",
    )
    expect(shapesIn(`await gitExec(directory, "init")`)).toContain("a hand-rolled `git init`")
    expect(shapesIn(`await exec("git", ["init"], { cwd })`)).toContain("a hand-rolled `git init`")
    expect(shapesIn(`yield* git("init")`)).toContain("a hand-rolled `git init`")
    expect(shapesIn("await $`git config user.email test@novaclaw.test`.cwd(dir).quiet()")).toContain(
      "the `user.email` / `user.name` fixture identity ritual",
    )
    expect(shapesIn(`await gitExec(directory, "config", "user.name", "Test")`)).toContain(
      "the `user.email` / `user.name` fixture identity ritual",
    )
  })

  test("it does NOT fire on the collapsed form, on scenario git, or on prose about it", () => {
    expect(shapesIn(`await using tmp = await tmpdir({ git: true })`)).toEqual([])
    expect(shapesIn(`const dir = yield* tmpdirScoped({ git: true })`)).toEqual([])
    expect(shapesIn("await $`git worktree add --no-checkout -b ${branch} ${dir}`.cwd(root).quiet()")).toEqual([])
    expect(shapesIn("await $`git commit --allow-empty --amend -m ${message}`.cwd(dir).quiet()")).toEqual([])
    expect(shapesIn("await $`git checkout -b feature/test`.cwd(tmp.path).quiet()")).toEqual([])
    expect(shapesIn("await $`git config init.defaultBranch trunk`.cwd(tmp.path).quiet()")).toEqual([])
    expect(shapesIn("await $`git config core.fsmonitor true`.cwd(dir).quiet()")).toEqual([])
    expect(shapesIn(`const user = { name: "Test" }`)).toEqual([])
    expect(shapesIn(stripComments("// this used to run git init and git config user.email\nconst x = 1"))).toEqual([])
  })

  test("an unledgered offender is what the sweep reports", () => {
    const synthetic: Source = {
      name: "packages/novaclaw/test/server/rogue.test.ts",
      text: "await $`git init`.cwd(dir).quiet()\nawait $`git config user.email test@novaclaw.test`.cwd(dir).quiet()",
    }
    const offenders = [synthetic]
      .filter((file) => !LEDGER.has(file.name))
      .flatMap((file) => {
        const found = shapesIn(file.text)
        return found.length === 0 ? [] : [`${file.name} → ${found.join(", ")}`]
      })
    expect(offenders).toEqual([
      "packages/novaclaw/test/server/rogue.test.ts → a hand-rolled `git init`, the `user.email` / `user.name` fixture identity ritual",
    ])
  })

  test("a fixture that stopped memoizing is what the reuse pin reports", () => {
    const regressed = `async function provisionGit(dir: string) {
      await gitExec(dir, "init")
      return dir
    }`
    expect(missingReuseMarkers(regressed)).toEqual(["gitTemplate ??=", "fs.cp(", "preserveTimestamps: true"])
    const fixture = sources.find((file) => file.name === "packages/novaclaw/test/fixture/fixture.ts")
    expect(missingReuseMarkers(fixture!.text)).toEqual([])
  })

  test("an entry point that grew its own ritual back is what the shared-path pin reports", () => {
    const drifted = `export async function tmpdir<T>(options?: TmpDirOptions<T>) {
      if (options?.git) await provisionGit(dirpath)
    }
    export function tmpdirScoped<E = never, R = never>(options?: { git?: boolean }) {
      if (options?.git) {
        yield* git("config", "user.email", "test@novaclaw.test")
      }
    }
    export const provideInstance = 0`
    expect(entryPointsMissingProvision(drifted)).toEqual(["tmpdirScoped (no longer calls provisionGit)"])
    expect(entryPointsMissingProvision("const nothing = 1")).toEqual([
      "tmpdir (could not be located in fixture.ts — update this guard)",
      "tmpdirScoped (could not be located in fixture.ts — update this guard)",
    ])
  })
})
