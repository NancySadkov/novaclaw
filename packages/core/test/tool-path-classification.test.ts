import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"


const SRC = path.join(import.meta.dir, "..", "src")
const ROOTS = ["tool", "jh", path.join("session", "runner")]

interface Source {
  readonly name: string
  readonly text: string
}


function collect(dir: string): Source[] {
  const out: Source[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collect(full))
      continue
    }
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue
    out.push({
      name: path.relative(SRC, full).replaceAll("\\", "/"),
      text: stripComments(fs.readFileSync(full, "utf8")),
    })
  }
  return out
}

const sources = ROOTS.flatMap((root) => collect(path.join(SRC, root)))

const RESOLVES_INPUT = /path\.resolve\(\s*location\.directory\s*,\s*[^)]*\binput\b/

const LEXICAL_CONTAINMENT = /FSUtil\.contains\(\s*location\.directory/

const STARTS_HOST_PROCESS = /from\s+["'](?:node:child_process|cross-spawn)["']|ChildProcess\.make\(/

const GATED = /HostExec\./

interface Ungated {
  readonly reason: string
  readonly residue?: RegExp
}

const UNGATED_LEDGER = new Map<string, Ungated>([
  [
    "jh/process-runner.ts",
    {
      reason:
        "the executor itself. §0.7.2 (jh/imports.test.ts) forbids src/jh/** from importing the gate, so " +
        "it executes a SpawnPlan handed to it by session/runner/strict.ts and decides nothing.",
    },
  ],
  [
    "tool/js-run.ts",
    {
      reason:
        "the js sandbox child. Its ENV is composed by tool/js.ts through the gate; the runtime binary is " +
        "resolved by a probe here (execPath vs bun vs node), so the exec cannot be planned upstream yet.",
    },
  ],
  [
    "tool/quality-provision.ts",
    {
      reason:
        "runs the permission-approved quality candidates with its own Shell.agentDefault() and the " +
        "inherited environment — a third host-exec call site still to re-point.",
    },
  ],
  [
    "session/runner/llm.ts",
    {
      reason:
        "runQualityCheck spawns the configured quality commands with its own shell resolution and the " +
        "inherited environment — same re-point as tool/quality-provision.ts.",
    },
  ],
])

describe("tool path classification", () => {
  test("the sweep actually has files to look at", () => {
    expect(sources.length).toBeGreaterThan(10)
  })

  test("the sweep recurses into every host-execution surface, not just src/tool", () => {
    for (const name of ["tool/bash.ts", "jh/process-runner.ts", "session/runner/strict.ts"])
      expect(sources.map((file) => file.name)).toContain(name)
  })

  test("a tool that resolves caller input against the location must classify it", () => {
    const offenders = sources
      .filter((file) => RESOLVES_INPUT.test(file.text))
      .filter((file) => !file.text.includes("mutation.resolve"))
      .map((file) => file.name)
    expect(offenders).toEqual([])
  })

  test("no tool contains a path lexically instead of canonically", () => {
    const offenders = sources.filter((file) => LEXICAL_CONTAINMENT.test(file.text)).map((file) => file.name)
    expect(offenders).toEqual([])
  })

  test("the file tools all still route through LocationMutation (the guard can actually fail)", () => {
    for (const name of [
      "tool/read.ts",
      "tool/write.ts",
      "tool/edit.ts",
      "tool/apply-patch.ts",
      "tool/trash.ts",
      "tool/glob.ts",
      "tool/grep.ts",
    ]) {
      const file = sources.find((item) => item.name === name)
      expect(file, `${name} missing from the sweep`).toBeDefined()
      expect(file!.text, `${name} no longer classifies its paths`).toContain("mutation.resolve")
    }
  })
})

describe("host execution goes through ONE gate", () => {
  test("no new ungated host spawner appears on the containment surface", () => {
    const offenders = sources
      .filter((file) => STARTS_HOST_PROCESS.test(file.text))
      .filter((file) => !GATED.test(file.text))
      .filter((file) => !UNGATED_LEDGER.has(file.name))
      .map((file) => file.name)
    expect(offenders).toEqual([])
  })

  test("the ledger can only shrink — a fixed or vanished entry must be deleted from it", () => {
    const stale: string[] = []
    for (const [name, entry] of UNGATED_LEDGER) {
      const file = sources.find((item) => item.name === name)
      if (file === undefined) {
        stale.push(`${name} (no longer exists)`)
        continue
      }
      if (!STARTS_HOST_PROCESS.test(file.text)) {
        stale.push(`${name} (no longer starts a host process)`)
        continue
      }
      if (entry.residue !== undefined) {
        if (!entry.residue.test(file.text))
          stale.push(`${name} (the ledgered ungated spawn is gone — drop the ledger entry)`)
        continue
      }
      if (GATED.test(file.text)) stale.push(`${name} (now consumes HostExec — drop the ledger entry)`)
    }
    expect(stale).toEqual([])
  })

  test("the extracted ownership boundary separates gated Strict from ungated quality checks", () => {
    const runner = sources.find((item) => item.name === "session/runner/llm.ts")
    const strictDrain = sources.find((item) => item.name === "session/runner/strict-drain.ts")
    expect(runner, "session/runner/llm.ts missing from the sweep").toBeDefined()
    expect(strictDrain, "session/runner/strict-drain.ts missing from the sweep").toBeDefined()
    expect(runner!.text, "runQualityCheck no longer spawns ungated — drop the ledger entry").toMatch(
      /ChildProcess\.make\(check\.command/,
    )
    expect(runner!.text, "llm.ts unexpectedly owns a gated host-exec path again").not.toMatch(GATED)
    expect(strictDrain!.text, "the Strict drain no longer passes the host-exec context").toMatch(
      /HostExec\.chainHasHostileBinding/,
    )
  })

  test("tool/bash.ts and the Strict runner both consume the gate", () => {
    for (const name of ["tool/bash.ts", "tool/js.ts", "session/runner/strict.ts", "session/runner/strict-drain.ts"]) {
      const file = sources.find((item) => item.name === name)
      expect(file, `${name} missing from the sweep`).toBeDefined()
      expect(file!.text, `${name} no longer goes through host-exec.ts`).toMatch(GATED)
    }
  })

  test("the session path never builds an UNGATED jh runner", () => {
    const offenders = sources
      .filter((file) => file.name.startsWith("session/") && /JhProcessRunner\.shellRunner\(/.test(file.text))
      .map((file) => file.name)
    expect(offenders).toEqual([])
  })

  test("the gate guards actually bite (negative control)", () => {
    const bareSpawn = `import { spawn } from "node:child_process"\nspawn(cmd, [], { env: { ...process.env } })`
    const effectSpawn = `const c = ChildProcess.make(command, [], { shell })`
    const gated = `import { HostExec } from "../host-exec"\nconst p = HostExec.plan(request)`
    expect(STARTS_HOST_PROCESS.test(bareSpawn) && !GATED.test(bareSpawn)).toBe(true)
    expect(STARTS_HOST_PROCESS.test(effectSpawn) && !GATED.test(effectSpawn)).toBe(true)
    expect(STARTS_HOST_PROCESS.test(`${bareSpawn}\n${gated}`) && !GATED.test(`${bareSpawn}\n${gated}`)).toBe(false)
    expect(/JhProcessRunner\.shellRunner\(/.test("const r = JhProcessRunner.shellRunner({ shell })")).toBe(true)
    expect(RESOLVES_INPUT.test("const p = path.resolve(location.directory, input.path)")).toBe(true)
    expect(LEXICAL_CONTAINMENT.test("if (!FSUtil.contains(location.directory, absolute)) fail()")).toBe(true)
  })
})
