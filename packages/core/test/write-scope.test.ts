import { describe, expect, test } from "bun:test"
import { mkdirSync, readdirSync, existsSync } from "node:fs"
import { homedir } from "node:os"
import path, { join, parse } from "node:path"
import { Global } from "@novaclaw/core/global"
import { Scratch } from "@novaclaw/core/scratch"
import { tmpdir } from "./fixture/tmpdir"


describe("design principle 11: we do not write outside the home", () => {
  test("no novaclaw-shaped entry is left at the root of the current drive", () => {
    const driveRoot = parse(process.cwd()).root
    let entries: string[]
    try {
      entries = readdirSync(driveRoot)
    } catch {
      return
    }
    const ours = entries.filter((n) => /^(kbmem_|novaclaw-kbmem)/i.test(n))
    expect(ours).toEqual([])
  })

  test("nothing of ours is left loose at the TOP LEVEL of the home directory", () => {
    let entries: string[]
    try {
      entries = readdirSync(homedir())
    } catch {
      return
    }
    const ours = entries.filter(
      (name) =>
        /^(nc-|novaclaw|kbmem_|novaclaw-kbmem)/i.test(name) || /^(undefined|null)$/i.test(name),
    )
    expect(
      ours,
      [
        "Loose NovaClaw-shaped entries at the top level of the home directory:",
        ...ours.map((name) => `  ${join(homedir(), name)}`),
        "",
        "  Scratch belongs in the repo's `tmp/`; instance state belongs in an XDG/AppData directory.",
        "  See AGENTS.md principle 11 — there is no fourth location and no scratch-file exemption.",
      ].join("\n"),
    ).toEqual([])
  })
})

describe("design principle 11: a stringified `undefined` never becomes a directory", () => {
  const NULLISH_SEGMENT = /(?:^|[\\/])(?:undefined|null)(?:[\\/]|$)/

  test("this instance's own paths carry no `undefined`/`null` segment", () => {
    const live = {
      data: Global.Path.data,
      cache: Global.Path.cache,
      config: Global.Path.config,
      state: Global.Path.state,
      log: Global.Path.log,
      repos: Global.Path.repos,
      bin: Global.Path.bin,
      tmp: Global.Path.tmp,
      scratch: Scratch.root(),
    }
    expect(Object.entries(live).filter(([, v]) => NULLISH_SEGMENT.test(v))).toEqual([])
    expect(Object.entries(live).filter(([, v]) => !path.isAbsolute(v))).toEqual([])
  })

  test("`ensureDirectories` refuses such a path instead of creating it", async () => {
    await using dir = await tmpdir()
    const control = path.join(dir.path, "control", "undefined", "novaclaw")
    mkdirSync(control, { recursive: true })
    expect(existsSync(control)).toBe(true)

    const poisoned = [
      path.join(dir.path, "guarded", String(undefined), "novaclaw"),
      path.join(dir.path, "guarded", String(null), "novaclaw"),
      path.join(dir.path, "guarded", "novaclaw", String(undefined)),
    ]
    const healthy = path.join(dir.path, "guarded", "real")

    const faults = Global.ensureDirectories([...poisoned, healthy])

    expect(faults.map((fault) => fault.directory)).toEqual(poisoned)
    expect(faults.every((fault) => /nullish/i.test(fault.message))).toBe(true)
    expect(poisoned.filter((entry) => existsSync(entry))).toEqual([])
    expect(existsSync(path.join(dir.path, "guarded", "undefined"))).toBe(false)
    expect(existsSync(path.join(dir.path, "guarded", "null"))).toBe(false)
    expect(existsSync(healthy)).toBe(true)
  })

  const FIXTURE = path.join(import.meta.dir, "fixture", "write-scope-poison.ts")
  const SCENARIOS = ["xdg-literal-undefined", "empty-homedir", "novaclaw-home-undefined", "temp-undefined"] as const

  for (const scenario of SCENARIOS)
    test(`the real resolver under \`${scenario}\` writes nothing named "undefined"`, async () => {
      await using dir = await tmpdir()
      const child = Bun.spawn([process.execPath, FIXTURE, scenario], {
        cwd: dir.path,
        env: { ...process.env, POISON_SANDBOX: dir.path, NODE_ENV: "" },
        stdout: "pipe",
        stderr: "pipe",
      })
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      const line = stdout.trim().split("\n").at(-1) ?? ""
      if (!line.startsWith("{"))
        throw new Error(`the poison fixture printed no report (exit ${exitCode}).\n${stdout}\n${stderr}`)
      const report = JSON.parse(line) as {
        twin: { target: string; created: boolean; strays: string[] }
        resolved: Record<string, string>
        resolveError?: string
        strays: string[]
      }

      expect(NULLISH_SEGMENT.test(report.twin.target)).toBe(true)
      expect(report.twin.created).toBe(true)
      expect(report.twin.strays.length).toBeGreaterThan(0)

      if (scenario === "empty-homedir") {
        expect(report.resolveError).toContain("Pass --home")
        expect(report.resolved).toEqual({})
      } else {
        expect(report.resolveError).toBeUndefined()
      }

      expect(Object.entries(report.resolved).filter(([, v]) => NULLISH_SEGMENT.test(v))).toEqual([])
      expect(Object.entries(report.resolved).filter(([, v]) => !path.isAbsolute(v))).toEqual([])
      expect(report.strays).toEqual([])
    })
})
