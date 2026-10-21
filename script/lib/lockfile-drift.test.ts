import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { lockfileDrift, workspaceDirs } from "./lockfile-drift"

const ROOT = join(import.meta.dir, "..", "..")
const lockText = () => readFileSync(join(ROOT, "bun.lock"), "utf8")

describe("bun.lock agrees with every manifest, so a frozen install on a fresh clone succeeds", () => {
  test("the sweep covers the real workspaces", () => {
    const dirs = workspaceDirs(ROOT)
    expect(dirs.length).toBeGreaterThan(10)
    expect(dirs).toContain("")
    expect(dirs).toContain("packages/core")
    expect(dirs).toContain("packages/sdk/js")
  })

  test("no manifest declares what bun.lock does not, and bun.lock names nothing a manifest dropped", () => {
    expect(lockfileDrift(ROOT, lockText())).toEqual([])
  })

  test("a dependency removed from a manifest but left in bun.lock is named", () => {
    const lock = Bun.JSONC.parse(lockText()) as {
      workspaces: Record<string, { dependencies?: Record<string, string> }>
      patchedDependencies?: Record<string, string>
    }
    lock.workspaces["packages/core"]!.dependencies = {
      ...lock.workspaces["packages/core"]!.dependencies,
      "@retired/worker": "0.18.2",
    }
    lock.patchedDependencies = { ...lock.patchedDependencies, "@retired/worker@0.18.2": "patches/retired.patch" }
    expect(lockfileDrift(ROOT, JSON.stringify(lock))).toEqual([
      'packages/core dependencies @retired/worker: manifest absent, bun.lock "0.18.2"',
      '(root) patchedDependencies @retired/worker@0.18.2: manifest absent, bun.lock "patches/retired.patch"',
    ])
  })
})
