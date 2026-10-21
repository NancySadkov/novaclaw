import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"


const CORE = path.resolve(import.meta.dir, "..")

const OWNER = "test/fixture/tmpdir.ts"

const SELF = path
  .relative(CORE, import.meta.path)
  .split(path.sep)
  .join("/")

const SKIP_DIRS = new Set(["node_modules", "dist", "out", "build", "coverage", "gen", ".git", ".turbo", ".vite"])

const CLAIMS_PREFIX = /["'`]novaclaw-core-test/

function collect(
  dir: string,
  out: { name: string; text: string }[],
  base: string = CORE,
): { name: string; text: string }[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collect(full, out, base)
      continue
    }
    if (!entry.isFile() || !/\.[cm]?tsx?$/.test(entry.name)) continue
    const name = path.relative(base, full).split(path.sep).join("/")
    out.push({ name, text: stripComments(fs.readFileSync(full, "utf8")) })
  }
  return out
}

function producers(files: ReadonlyArray<{ name: string; text: string }>): string[] {
  return files.filter((file) => file.name !== SELF && CLAIMS_PREFIX.test(file.text)).map((file) => file.name)
}

const sources = collect(CORE, [])

const PACKAGES = path.resolve(CORE, "..")
const workspaceSources = collect(PACKAGES, [], PACKAGES)

describe("the novaclaw-core-test-* temp namespace has exactly one producer", () => {
  test("the sweep reached this package", () => {
    expect(sources.length).toBeGreaterThan(200)
    expect(sources.map((file) => file.name)).toContain(OWNER)
    expect(sources.map((file) => file.name)).toContain("test/effect/cross-spawn-spawner.test.ts")
  })

  test("only the fixture names the prefix", () => {
    expect(
      producers(sources)
        .filter((name) => name !== OWNER)
        .map(
          (name) =>
            `${name} creates temp directories in the "novaclaw-core-test-" namespace that ` +
            `${OWNER} reaps. Use \`import { tmpdir } from ".../fixture/tmpdir"\` instead — a second ` +
            "producer either leaks (no reap of its own) or gets reaped out from under a live run.",
        ),
    ).toEqual([])
  })

  test("the guard actually bites (negative control)", () => {
    expect(
      producers([
        { name: "test/offender.test.ts", text: 'await fs.mkdtemp(path.join(os.tmpdir(), "novaclaw-core-test-"))' },
        { name: "test/converged.test.ts", text: 'import { tmpdir } from "../fixture/tmpdir"' },
        { name: "test/other-prefix.test.ts", text: 'await fs.mkdtemp(path.join(os.tmpdir(), "novaclaw-log-test-"))' },
      ]),
    ).toEqual(["test/offender.test.ts"])

    expect(
      producers(
        [
          {
            name: "test/prose.test.ts",
            text: '// used to be mkdtemp(os.tmpdir(), "novaclaw-core-test-")\nconst x = 1',
          },
        ].map((file) => ({ ...file, text: stripComments(file.text) })),
      ),
    ).toEqual([])

    expect(producers(sources)).toEqual([OWNER])
  })
})

describe("a PID-named path in the shared temp root is reaped, or it does not exist", () => {
  const SHARED_ROOT_PID = /tmpdir\(\)[^\n]*process\.pid/

  const REAPERS: ReadonlyArray<string> = [
    "core/test/fixture/tmpdir.ts", // reapAbandonedRoots()
    "core/test/fixture/git.ts", // reapAbandonedTemplateRoots()
    "core/test/preload.ts", // reaps novaclaw-test-home/<pid> by PID liveness (added 2026-08-06)
    "novaclaw/test/fixture/fixture.ts", // reapAbandonedTemplateRoots()
    "novaclaw/test/preload.ts", // reaps novaclaw-test-data-<pid> by PID liveness (added 2026-08-06)
  ]

  const REAP_EVIDENCE = /process\.kill\([^)]*,\s*0\)/

  const isSelf = (name: string) => name === SELF || name.endsWith(`/${SELF}`)

  const offenders = (files: ReadonlyArray<{ name: string; text: string }>): string[] =>
    files.filter((f) => !isSelf(f.name) && !REAPERS.includes(f.name) && SHARED_ROOT_PID.test(f.text)).map((f) => f.name)

  test("no unreaped file names a PID path at the temp root", () => {
    expect(
      offenders(workspaceSources).map(
        (name) =>
          `${name} builds a temp path from os.tmpdir() + process.pid without a reaper. A killed run ` +
          "leaves that file behind and PID reuse hands it to a LATER run as live state — the 257 " +
          'abandoned novaclaw-initiation-*.db files, and the "exhausted vs charged" flake they caused. ' +
          'Use `import { tmpdir } from ".../fixture/tmpdir"`, which is mkdtemp-unique and reaped.',
      ),
    ).toEqual([])
  })

  test("the guard bites, and does not flag the safe shape (negative control)", () => {
    expect(
      offenders([
        {
          name: "test/offender.test.ts",
          text: "const f = path.join(os.tmpdir(), `thing-${process.pid}.db`)",
        },
        {
          name: "test/safe-unique-dir.test.ts",
          text: 'const D = fs.mkdtempSync(path.join(os.tmpdir(), "x-"))\nconst f = path.join(D, `y-${process.pid}.db`)',
        },
        { name: "test/converged.test.ts", text: 'import { tmpdir } from "../fixture/tmpdir"' },
      ]),
    ).toEqual(["test/offender.test.ts"])
  })

  test("the workspace sweep really crossed the package boundary", () => {
    const names = workspaceSources.map((f) => f.name)
    expect(names).toContain("core/test/messenger-initiation-budget.test.ts")
    expect(names).toContain("novaclaw/test/preload.ts")
    expect(names.length).toBeGreaterThan(sources.length)
  })

  test("every allowlisted file actually contains a PID-liveness reap", () => {
    const byName = new Map(workspaceSources.map((f) => [f.name, f.text]))
    const unproven = REAPERS.filter((name) => {
      const text = byName.get(name)
      return text === undefined || !REAP_EVIDENCE.test(text)
    })
    expect(
      unproven.map(
        (name) =>
          `${name} is allowlisted as a reaper but contains no \`process.kill(pid, 0)\` liveness probe. ` +
          "Either it does not reap — in which case fix the file, not the list — or the probe moved and " +
          "this evidence check needs updating deliberately.",
      ),
    ).toEqual([])
  })
})
