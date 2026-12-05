import { describe, expect, test } from "bun:test"
import { bypassesGuard, hasEnoughCommitCapacity, hasEnoughCommitHeadroom, heavyJobLabels } from "./heavy-guard"

describe("heavy job classification", () => {
  test("bounded admission reserves the entire build budget below the host commit ceiling", () => {
    const gb = 1024 ** 3
    expect(hasEnoughCommitCapacity(24.1 * gb, 32 * gb)).toBe(false)
    expect(hasEnoughCommitCapacity(24 * gb, 32 * gb, 1.25 * gb)).toBe(true)
    expect(hasEnoughCommitCapacity(28 * gb, 32 * gb, 1.25 * gb)).toBe(false)
    for (const bytes of [0, -1, NaN, Infinity]) expect(hasEnoughCommitCapacity(24 * gb, 32 * gb, bytes)).toBe(false)
    expect(hasEnoughCommitCapacity(NaN, 32 * gb, 1.25 * gb)).toBe(false)
  })
  test("treats a managed llama.cpp server as incompatible with the test suite", () => {
    expect(
      heavyJobLabels(
        "llama-server.exe",
        'llama-server.exe --model "Qwen3.5-4B-Q4_K_M.gguf" --ctx-size 65536 --port 11343',
      ),
    ).toEqual(["a local llama.cpp model server"])
  })

  test("does not mistake a diagnostic PowerShell query for the heavy job it mentions", () => {
    expect(
      heavyJobLabels(
        "powershell.exe",
        "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'llama-server|tsgo' }",
      ),
    ).toEqual([])
  })

  test("keeps typechecks and release builds mutually exclusive with tests", () => {
    expect(heavyJobLabels("tsgo.exe", "tsgo --noEmit -p tsconfig.json")).toEqual(["a typecheck (tsgo)"])
    expect(heavyJobLabels("app-builder.exe", "app-builder electron-builder package")).toContain(
      "an electron-builder package step",
    )
    expect(heavyJobLabels("bun.exe", "bun --smol C:\\repo\\script\\bounded-build.ts --desktop")).toContain(
      "a desktop build controller",
    )
    expect(
      heavyJobLabels("powershell.exe", 'powershell -File "C:\\repo\\script\\bounded-build.ps1" -BuildScript build.bat'),
    ).toEqual(["a desktop build controller"])
    expect(heavyJobLabels("pwsh.exe", 'pwsh -Command "Get-Content script/bounded-build.ps1"')).toEqual([])
  })

  test("the test runner cannot bypass the guard with force or CI environment flags", () => {
    const environment = { NOVACLAW_SKIP_HEAVY_GUARD: "1", CI: "true" }
    expect(bypassesGuard(["bun", "test", "--force"], environment, { allowOverride: false })).toBe(false)
    expect(bypassesGuard(["bun", "build", "--force"], {}, { allowOverride: true })).toBe(true)
  })

  test("refuses a heavy job by commit headroom, never by free RAM", () => {
    const GB = 1024 ** 3
    expect(hasEnoughCommitHeadroom(40 * GB + 1, 46 * GB)).toBe(false)
    expect(hasEnoughCommitHeadroom(40 * GB, 46 * GB)).toBe(true)
    expect(hasEnoughCommitHeadroom(44 * GB, 46 * GB, 2.5 * GB)).toBe(false)
    expect(hasEnoughCommitHeadroom(43.5 * GB, 46 * GB, 2.5 * GB)).toBe(true)
    expect(hasEnoughCommitHeadroom(Number.NaN, 46 * GB)).toBe(false)
    expect(hasEnoughCommitHeadroom(1 * GB, 0)).toBe(false)
  })

  test("🔴 nothing in the guard, planner or scheduler reads free physical RAM on Windows", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs")
    const { join } = require("node:path") as typeof import("node:path")
    for (const file of ["heavy-guard.ts", "memory-plan.ts", "run-schedule.ts"]) {
      const source = readFileSync(join(import.meta.dir, file), "utf8")
      expect(source, file).not.toMatch(/residentBytes|residentPeakMb|hasEnoughFreeMemory|minimumFreeBytes/)
    }
    const guard = readFileSync(join(import.meta.dir, "heavy-guard.ts"), "utf8")
    const windowsBranch = guard.slice(guard.indexOf('if (process.platform === "win32") {\n    const jobs'), guard.indexOf("if (options.ownWorkInFlight) return { ok: true }\n  const freeFraction"))
    expect(windowsBranch.length).toBeGreaterThan(100)
    expect(windowsBranch).not.toContain("freemem")
  })

  test("🔴 no script decides from free physical RAM on Windows, where allocations fail on commit charge", () => {
    const { readdirSync, readFileSync, statSync } = require("node:fs") as typeof import("node:fs")
    const { join } = require("node:path") as typeof import("node:path")
    const scriptRoot = join(import.meta.dir, "..")
    const offenders: string[] = []
    const walk = (folder: string) => {
      for (const name of readdirSync(folder)) {
        const full = join(folder, name)
        if (name === "node_modules" || name === "tmp") continue
        if (statSync(full).isDirectory()) walk(full)
        else if (/\.(ts|ps1|bat)$/.test(name) && !name.endsWith(".test.ts") && /FreePhysicalMemory/.test(readFileSync(full, "utf8")))
          offenders.push(full.slice(scriptRoot.length + 1))
      }
    }
    walk(scriptRoot)
    expect(offenders).toEqual([])
  })
})

describe("a run unit is not a heavy job", () => {
  test("🔴 `desktop`'s own argv names electron-builder.config.test.ts and must not read as a build", () => {
    const cmd = String.raw`"C:\Users\x\bun.exe" test src electron-builder.config.test.ts scripts --timeout=15000`
    expect(heavyJobLabels("bun.exe", cmd)).toEqual([])
  })

  test("a real electron-builder step is still caught", () => {
    expect(heavyJobLabels("node.exe", "node ./node_modules/electron-builder/cli.js --win")).toContain(
      "an electron-builder package step",
    )
    expect(heavyJobLabels("app-builder.exe", "app-builder.exe blockmap")).not.toEqual([])
  })

  test("🔴 a rival RUNNER is still caught — it is `bun script/test.ts`, never `bun test`", () => {
    expect(heavyJobLabels("bun.exe", "bun script/test.ts --full")).toContain("another test suite run")
    expect(heavyJobLabels("bun.exe", "bun run test")).toEqual([])
  })
})
