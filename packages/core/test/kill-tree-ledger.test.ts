import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"


const ROOT = path.resolve(import.meta.dir, "..", "..", "..")

const SCAN_ROOTS = ["packages", "script"] as const

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  "build",
  "coverage",
  "gen", // generated SDK client — never hand-edited (AGENTS.md → Known pitfalls #7)
  ".git",
  ".turbo",
  ".vite",
  "playwright-report",
  "test-results",
])

const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"]

const SELF = "packages/core/test/kill-tree-ledger.test.ts"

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

const sources = SCAN_ROOTS.reduce<Source[]>((acc, root) => collect(path.join(ROOT, root), acc), [])

const SHAPES: ReadonlyArray<{ readonly what: string; readonly re: RegExp }> = [
  { what: "taskkill", re: /\btaskkill\b/i },
  { what: "a process-group signal", re: /\bkill\(\s*-/ },
  { what: "the Windows /T /F tree flags", re: /\/[tT]\b[^\n]{0,12}\/[fF]\b|\/[fF]\b[^\n]{0,12}\/[tT]\b/ },
  { what: "a descendant probe", re: /\bpgrep\b|\bParentProcessId\b/ },
]

const shapesIn = (text: string): string[] => SHAPES.filter((shape) => shape.re.test(text)).map((shape) => shape.what)

const LEDGER = new Map<string, string>([
  [
    "packages/novaclaw/src/session-worker/process-probe.ts",
    "Reads, never kills: when a session worker goes silent, the server's probe lists that worker's direct " +
      "children by ParentProcessId so the reap record shows whether the worker sat in a synchronous child-process " +
      "wait. It signals nothing; killing still goes through kill-tree.ts.",
  ],
  [
    "packages/core/src/util/kill-tree.ts",
    "THE implementation. A leaf module importing `node:` builtins and nothing else, so the jh engine " +
      "can take it without violating §0.7.2 (jh/imports.test.ts). Re-exported as `Shell.killTree` / " +
      "`Shell.killTreeSync`. Behaviour is asserted against real process trees in shell-kill-tree.test.ts.",
  ],
  [
    "packages/desktop/scripts/smoke-artifact.ts",
    "`packages/desktop` deliberately declares NO `@novaclaw/core` dependency — its own scripts/utils.ts " +
      "says so in as many words ('so these build scripts need no dependency on the kernel'), and " +
      "src/main/index.ts refuses one for six lines of code. This script also runs against a PACKAGED exe " +
      "from outside the workspace graph, and it is step 4 of both build scripts (a non-zero exit fails " +
      "the build). Collapsing it means adding that dependency edge, which is a packaging decision, not a " +
      "cleanup. Its own kill is win32 `taskkill /f /t` + POSIX group SIGKILL: correct on Windows, and on " +
      "POSIX missing the ppid snapshot and the grace window.",
  ],
  [
    "packages/watchdog/smoke.ts",
    "`packages/watchdog` is a RUST package: it has a Cargo.toml and no package.json at all, so it is " +
      "not in the bun workspace graph and cannot resolve `@novaclaw/core` by name. The only way to " +
      "import `Shell.killTree` here is a relative path up into the kernel's source tree, which would " +
      "make a Rust crate's smoke harness depend on TypeScript it is deliberately outside of — the same " +
      "packaging decision the desktop entry above declines to make, one step further. The script's job " +
      "is also the argument: it supervises a watchdog supervising a child, and its kill must survive " +
      "the watchdog being the thing that is broken. Windows-only `taskkill /f /t`; the POSIX leg is a " +
      "plain `kill`, which is enough because it only ever kills processes it spawned itself. FILED.",
  ],
  [
    "script/test.ts",
    "TWO sites now: `reapOrphans` (the harness's own orphan reaper, and the reason a wall-clock-killed " +
      "unit no longer poisons the next one — a leaked bun child holding 4.89 GB, 2026-07-27) and " +
      "`killTree` (added 2026-09-02 with the concurrent runner). Two reasons it stays, both structural: " +
      "(a) `script/` declares only dev dependencies — it became the `@novaclaw/repo-script` workspace " +
      "on 2026-07-29 purely so it gets typechecked — so `@novaclaw/core` would be a new runtime edge " +
      "from the harness into the kernel; (b) the harness must not import the code it tests, or a broken " +
      "`core` crashes `bun run test` at import instead of reporting `core FAIL`. " +
      "⚠️ CORRECTED 2026-09-02: this reason used to carry a third leg — 'it is synchronous throughout, " +
      "inside a spawnSync loop' — and that is now FALSE. Phase 2 is an async pool, so the harness's " +
      "kills are async-capable and that leg no longer argues for anything. It is struck rather than " +
      "quietly dropped because a ledger entry is read as the justification for the exemption, and an " +
      "exemption resting on a premise that has expired is how a list like this rots. (a) and (b) are " +
      "unaffected by the rewrite and are sufficient on their own.",
  ],
  [
    "packages/novaclaw/test/lib/cli-process.ts",
    "Test helper for the CLI integration suites. Not collapsed in Wave 1 (out of the C2 file " +
      "ownership); a win32-only `Bun.spawnSync` taskkill, so its POSIX leg is root-only. FILED.",
  ],
  [
    "packages/core/test/util/flock.test.ts",
    "Kills the lock-holder child it spawned. Not collapsed in Wave 1 (out of the C2 file ownership). FILED.",
  ],
  [
    "packages/novaclaw/test/util/instance-job.test.ts",
    "Kills the single parent process it spawned with `taskkill /f` and deliberately NO `/t` — the test " +
      "is about job-object membership, so cooperative tree-kill is not in play. Not collapsed in Wave 1 " +
      "(out of the C2 file ownership). FILED.",
  ],
  [
    "packages/core/test/util/effect-flock.test.ts",
    "Same as flock.test.ts — the Effect-flavoured twin of that suite. FILED.",
  ],
  [
    "packages/core/src/database/instance-lock.ts",
    "Not a kill. The single-instance refusal message quotes the exact `taskkill /PID … /T` command so its owner can stop the blocking instance. There is no spawned process to route through `Shell.killTree` here.",
  ],
])

const COLLAPSED: ReadonlyArray<readonly [string, RegExp]> = [
  ["packages/core/src/cross-spawn-spawner.ts", /\bkillTree(?:Sync)?\(/],
  ["packages/core/src/jh/process-runner.ts", /\bkillTree\(/],
  ["packages/core/src/pty.ts", /\bkillTreeSync\(/],
  ["packages/core/src/util/owned-processes.ts", /\bkillTree(?:Sync)?\(/],
  ["packages/novaclaw/src/util/process.ts", /\bShell\.killTree\(/],
  ["packages/novaclaw/src/cli/cmd/serve.ts", /\bkillTreeSync\(/],
  ["packages/app/scripts/dev-with-backend.ts", /\bkillTreeSync\(/],
  ["packages/desktop/src/main/server.ts", /\bkillTreeSync\(/],
]

describe("the sweep", () => {
  test("actually has the repository to look at", () => {
    expect(sources.length).toBeGreaterThan(1_000)
  })

  test("reaches every package that has ever held a tree kill, plus the build tooling", () => {
    const names = new Set(sources.map((file) => file.name))
    for (const name of [
      "packages/core/src/util/kill-tree.ts",
      "packages/core/src/cross-spawn-spawner.ts",
      "packages/novaclaw/src/util/process.ts",
      "packages/app/scripts/dev-with-backend.ts",
      "packages/desktop/scripts/smoke-artifact.ts",
      "script/test.ts",
    ])
      expect(names, `${name} is not in the sweep`).toContain(name)
  })
})

describe("there is exactly ONE process-tree kill", () => {
  test("no unledgered file hand-rolls one", () => {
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
        stale.push(`${name} (no longer hand-rolls a tree kill — drop the ledger entry)`)
    }
    expect(stale).toEqual([])
  })

  test("the canonical implementation is the one the ledger points at", () => {
    const canonical = sources.find((file) => file.name === "packages/core/src/util/kill-tree.ts")
    expect(canonical, "packages/core/src/util/kill-tree.ts vanished from the sweep").toBeDefined()
    const found = shapesIn(canonical!.text)
    expect(found).toContain("taskkill")
    expect(found).toContain("a process-group signal")
    expect(found).toContain("the Windows /T /F tree flags")
    for (const marker of ["export async function killTree", "export function killTreeSync"])
      expect(canonical!.text, `kill-tree.ts no longer exports ${marker}`).toContain(marker)
  })

  test("`Shell` still re-exports it under the name the rest of the tree imports", () => {
    const shell = sources.find((file) => file.name === "packages/core/src/shell.ts")
    expect(shell, "packages/core/src/shell.ts vanished from the sweep").toBeDefined()
    expect(shell!.text).toContain("./util/kill-tree")
    for (const name of ["killTree", "killTreeSync", "descendantsOf"])
      expect(shell!.text, `Shell no longer re-exports ${name}`).toContain(name)
  })

  test("every site Wave 1 collapsed still reaches the canonical kill", () => {
    const regressed: string[] = []
    for (const [name, expected] of COLLAPSED) {
      const file = sources.find((item) => item.name === name)
      if (file === undefined) {
        regressed.push(`${name} (missing from the sweep)`)
        continue
      }
      if (!expected.test(file.text)) regressed.push(`${name} (no longer calls ${String(expected)})`)
    }
    expect(regressed).toEqual([])
  })
})

describe("the guard actually bites (negative control)", () => {
  test("each shape matches the copy it was written for", () => {
    expect(shapesIn(`spawn("taskkill", ["/pid", String(pid), "/f", "/t"])`)).toContain("taskkill")
    expect(shapesIn("exec(`taskkill /pid ${proc.pid} /T /F`)")).toContain("taskkill")
    expect(shapesIn(`process.kill(-child.pid, "SIGKILL")`)).toContain("a process-group signal")
    expect(shapesIn(`proc.kill( -pid )`)).toContain("a process-group signal")
    expect(shapesIn(`spawnSync("nokill", ["/T", "/F", "/PID", String(child)])`)).toContain(
      "the Windows /T /F tree flags",
    )
    expect(shapesIn(`spawnSync("pgrep", ["-P", String(pid)])`)).toContain("a descendant probe")
    expect(shapesIn(`Get-CimInstance Win32_Process -Filter "ParentProcessId=$pid"`)).toContain("a descendant probe")
  })

  test("it does NOT fire on the correct thing, or on prose about it", () => {
    expect(shapesIn(`await Shell.killTree(proc, { exited })`)).toEqual([])
    expect(shapesIn(`killTreeSync(child.pid)`)).toEqual([])
    expect(shapesIn(`handle.kill("SIGTERM")`)).toEqual([])
    expect(shapesIn(`await Shell.killTree(-1)`)).toEqual([])
    expect(shapesIn(`const files = yield* ripgrep.find({ cwd })`)).toEqual([])
    expect(shapesIn(stripComments(`// this used to run taskkill /T /F and process.kill(-pid)\nconst x = 1`))).toEqual(
      [],
    )
  })

  test("an unledgered offender is what the sweep reports", () => {
    const synthetic: Source = { name: "packages/somewhere/rogue.ts", text: `spawnSync("taskkill", ["/f", "/t"])` }
    const offenders = [synthetic]
      .filter((file) => !LEDGER.has(file.name))
      .flatMap((file) => {
        const found = shapesIn(file.text)
        return found.length === 0 ? [] : [`${file.name} → ${found.join(", ")}`]
      })
    expect(offenders).toEqual(["packages/somewhere/rogue.ts → taskkill, the Windows /T /F tree flags"])
  })
})
