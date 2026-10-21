import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  bunfigFreezesLockfile,
  invocationKey,
  scanInstallInvocations,
  stripComments,
  type InstallInvocation,
} from "./install-paths"


const ROOT = join(import.meta.dir, "..", "..")

const TREE_MUTATING_INSTALLS: readonly string[] = [
  'packages/novaclaw/script/build.ts :: bun install --os="*" --cpu="*" @ff-labs/fff-bun@${pkg.dependencies["@ff-labs/fff-bun"]}',
  // ⚠️ A second entry lived here until 2026-09-01 (RF-13-15's sibling, RF-24-13):
  // `http-recorder/script/verify-package.ts :: npm install "--ignore-scripts" …`, which packed the
  // package and installed the tarball into a throwaway directory. It was the tree's ONE npm
  // invocation. It went with the script, which could never run: `pack.ts` built its tarball path from
  // `pkg.version` and that manifest declares no `version`, so the name resolved to `…-undefined.tgz`
  // — and the package is `@novaclaw/http-recorder`, so `bun pm pack` would not have written that
  // filename even with one. The publication posture around it (`publishConfig`, `keywords`,
  // `homepage`, `bugs`) went too: the standing rule is that we never publish to npm.
  //
  // 🔴 **So this list is now empty of npm, and that is the STRONGER guarantee** — not a gap. The
  // scan below still runs; an entry reappearing here means someone reintroduced an npm invocation,
  // and npm runs every dependency's `postinstall` by default where bun runs them only for
  // `trustedDependencies`. Do not delete this comment to tidy an empty-looking list.
]

const fixtures: string[] = []
function fixtureRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "install-paths-"))
  fixtures.push(root)
  for (const [relative, content] of Object.entries(files)) {
    const absolute = join(root, relative)
    mkdirSync(join(absolute, ".."), { recursive: true })
    writeFileSync(absolute, content)
  }
  return root
}

describe("the repo's install paths", () => {
  const invocations = scanInstallInvocations(ROOT)

  test("the scan actually finds this repo's install paths", () => {
    expect(invocations.length).toBeGreaterThanOrEqual(2)
    expect(invocations.map((item) => item.file)).toContain("build-linux.sh")
  })

  test("every lockfile-replaying install refuses rather than re-resolves", () => {
    const offenders = invocations.filter((item) => item.kind === "bare" && !item.frozen).map(invocationKey)
    expect(offenders).toEqual([])
  })

  test("tree-mutating installs are pinned by name (shrink-only)", () => {
    const found = invocations
      .filter((item) => item.kind === "specifier")
      .map(invocationKey)
      .sort()
    expect(found).toEqual([...TREE_MUTATING_INSTALLS].sort())
  })

  test("the root bunfig freezes the lockfile for every install, including from a subdirectory", () => {
    expect(bunfigFreezesLockfile(join(ROOT, "bunfig.toml"))).toBe(true)
  })

  test("bun.lock exists and is tracked — without it the freeze is inert", () => {
    expect(existsSync(join(ROOT, "bun.lock"))).toBe(true)
    const tracked = Bun.spawnSync(["git", "ls-files", "--error-unmatch", "bun.lock"], { cwd: ROOT })
    expect({ exitCode: tracked.exitCode, stderr: tracked.stderr.toString().trim() }).toEqual({
      exitCode: 0,
      stderr: "",
    })
  })
})

describe("the scanner itself", () => {

  test("an unfrozen bare install is caught, in every shape it can be written", () => {
    const root = fixtureRepo({
      "release.sh": "#!/usr/bin/env bash\nbun install\n",
      "package.json": JSON.stringify({ scripts: { setup: "bun install --cwd packages/x" } }),
      "script/deploy.ts": "await $`pnpm install`\n",
    })
    const offenders = scanInstallInvocations(root)
      .filter((item) => item.kind === "bare" && !item.frozen)
      .map((item) => item.file)
      .sort()
    expect(offenders).toEqual(["package.json", "release.sh", "script/deploy.ts"])
  })

  test("a frozen bare install is not reported", () => {
    const root = fixtureRepo({
      "release.sh": "bun install --frozen-lockfile\n",
      "package.json": JSON.stringify({ scripts: { setup: "npm ci" } }),
    })
    expect(scanInstallInvocations(root).filter((item) => !item.frozen)).toEqual([])
  })

  test("PROSE is not an install path — comments and message strings are stripped", () => {
    const root = fixtureRepo({
      "release.sh": '# bun install is ~800 MB of disk\necho "run bun install first"\nprogress "bun install"\n',
      "script/note.ts": "// npm install would be wrong here\n/* bun install */\n",
    })
    expect(scanInstallInvocations(root)).toEqual([])
  })

  test("a package specifier makes it an add, not a replay", () => {
    const root = fixtureRepo({ "script/build.ts": 'await $`bun install --os="*" some-pkg@1.2.3`\n' })
    const found = scanInstallInvocations(root)
    expect(found.map((item) => item.kind)).toEqual(["specifier"])
    const withCwd = fixtureRepo({ "release.sh": "bun install --cwd packages/desktop/native\n" })
    expect(scanInstallInvocations(withCwd).map((item) => item.kind)).toEqual(["bare"])
  })

  test("the argv-array form is found too", () => {
    const root = fixtureRepo({ "script/verify.ts": 'await run(["npm", "install", archive], directory)\n' })
    const found = scanInstallInvocations(root)
    expect(found.map((item) => ({ kind: item.kind, manager: item.manager }))).toEqual([
      { kind: "specifier", manager: "npm" },
    ])
  })

  test("bunfigFreezesLockfile reads the setting, not the word", () => {
    const root = fixtureRepo({
      "commented.toml": "[install]\n# frozenLockfile = true\nexact = true\n",
      "wrong-section.toml": "[install]\nexact = true\n\n[test]\nfrozenLockfile = true\n",
      "off.toml": "[install]\nfrozenLockfile = false\n",
      "on.toml": "[install]\nexact = true\nfrozenLockfile = true\n",
    })
    expect({
      commented: bunfigFreezesLockfile(join(root, "commented.toml")),
      wrongSection: bunfigFreezesLockfile(join(root, "wrong-section.toml")),
      off: bunfigFreezesLockfile(join(root, "off.toml")),
      on: bunfigFreezesLockfile(join(root, "on.toml")),
    }).toEqual({ commented: false, wrongSection: false, off: false, on: true })
  })

  test("stripComments blanks rather than deletes, so line numbers survive", () => {
    const stripped = stripComments("a\n/* x\n y */\nb // c\n", "ts")
    expect(stripped.split("\n").length).toBe(5)
    expect(stripped.split("\n")[3]?.trimEnd()).toBe("b")
  })

  test("glob and URL literals cannot hide a later install invocation", () => {
    const root = fixtureRepo({
      "script/build.ts":
        'const glob = "**/*"\nconst url = "https://example.test"\nawait $`bun install --frozen-lockfile`\nconst later = "**/*"\n',
    })
    expect(scanInstallInvocations(root).map((item) => ({ line: item.line, frozen: item.frozen }))).toEqual([
      { line: 3, frozen: true },
    ])
  })
})

process.on("exit", () => {
  for (const root of fixtures) rmSync(root, { recursive: true, force: true })
})

const _shape: (invocation: InstallInvocation) => string = invocationKey
void _shape
