import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import fs from "node:fs"
import path from "node:path"
import { cliIt } from "../lib/cli-process"
import type { RunResult } from "../lib/cli-process"

function expectRefused(result: RunResult, code: number, ...names: string[]) {
  expect(result.outputDiscarded ?? false, "the child was KILLED — it blocked instead of refusing").toBe(false)
  expect(result.exitCode).toBe(code)
  expect(result.durationMs).toBeLessThan(25_000)
  const output = result.stdout + result.stderr
  for (const name of names) expect(output).toContain(name)
}

function catalogFixture(home: string): string {
  const file = path.join(home, "models-fixture.json")
  fs.writeFileSync(
    file,
    JSON.stringify({
      openai: { id: "openai", name: "OpenAI", env: ["OPENAI_API_KEY"], models: {} },
    }),
  )
  return file
}

const CREDENTIAL = JSON.stringify({ openai: { type: "api", key: "stored-key" } })

describe("a CLI command that fails exits non-zero", () => {
  cliIt.concurrent(
    "a usage refusal exits 2 and a failed operation exits 1 — the codes are not both flattened to 1",
    ({ home, novaclaw }) =>
      Effect.gen(function* () {
        const env = { NOVACLAW_DB: path.join(home, "instance.db") }

        const usage = yield* novaclaw.spawn(["export"], { env, timeoutMs: 25_000 })
        expectRefused(usage, 2, "nova-cli export <sessionID>")

        const failed = yield* novaclaw.spawn(["mcp", "debug", "never-added"], { env, timeoutMs: 25_000 })
        expectRefused(failed, 1, "MCP server not found: never-added")

        const list = yield* novaclaw.spawn(["mcp", "list"], { env, timeoutMs: 25_000 })
        novaclaw.expectExit(list, 0)
      }),
    120_000,
  )

  cliIt.concurrent(
    "the pruned leaves are GONE, and the shell says so rather than half-working",
    ({ home, novaclaw }) =>
      Effect.gen(function* () {
        const env = { NOVACLAW_DB: path.join(home, "instance.db") }
        for (const argv of [
          ["providers", "login"],
          ["providers", "logout"],
          ["agent", "create"],
          ["mcp", "add"],
          ["mcp", "auth"],
          ["mcp", "logout"],
          ["session", "list"],
          ["debug", "rg"],
          ["debug", "file"],
          ["debug", "wait"],
        ]) {
          const result = yield* novaclaw.spawn(argv, { env, timeoutMs: 25_000 })
          expect(result.outputDiscarded ?? false, `\`${argv.join(" ")}\` blocked instead of being unknown`).toBe(false)
          expect(result.exitCode, `\`${argv.join(" ")}\` still runs`).not.toBe(0)
        }
      }),
    240_000,
  )
})

const BLOCKING_CALLS = [
  "prompts.select(",
  "prompts.confirm(",
  "prompts.text(",
  "prompts.password(",
  "prompts.multiselect(",
  "prompts.groupMultiselect(",
  "prompts.autocomplete(",
  "Prompt.select(",
  "Prompt.text(",
  "Prompt.password(",
  "Prompt.autocomplete(",
  "UI.input(",
]

const STILL_INTERACTIVE: string[] = []

const MUST_NOT_BLOCK = ["cmd/mcp.ts", "cmd/providers.ts", "cmd/run.ts", "cmd/agent.ts", "cmd/export.ts"]

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return entry.isFile() && full.endsWith(".ts") ? [full] : []
  })
}

function withoutComments(text: string): string[] {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => {
      const trimmed = line.trimStart()
      return !trimmed.startsWith("//") && !trimmed.startsWith("*")
    })
}

test("no CLI command leaf gains a new blocking prompt", () => {
  const cliRoot = path.resolve(import.meta.dir, "../../src/cli")
  const offenders: string[] = []
  for (const file of sourceFiles(cliRoot)) {
    if (file.endsWith(path.join("effect", "prompt.ts"))) continue
    const relative = path.relative(cliRoot, file).replaceAll(path.sep, "/")
    withoutComments(fs.readFileSync(file, "utf8")).forEach((line, index) => {
      for (const call of BLOCKING_CALLS) {
        if (line.includes(call)) offenders.push(`${relative}:${index + 1}: ${line.trim()}`)
      }
    })
  }

  const files = [...new Set(offenders.map((entry) => entry.split(":")[0]))]
  expect(
    files.filter((file) => !STILL_INTERACTIVE.includes(file)),
    offenders.join("\n"),
  ).toEqual([])
  for (const owned of MUST_NOT_BLOCK) {
    expect(
      offenders.filter((entry) => entry.startsWith(owned)),
      `${owned} must never block on a human`,
    ).toEqual([])
  }
  // ⚠️ `STILL_INTERACTIVE` is an allowance, not a requirement: when one of those leaves is fixed,
  // delete its entry — an allowlist that outlives what it excused exempts a file nobody meant to.
})
