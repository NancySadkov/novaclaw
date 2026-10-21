import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { environmentUpdate } from "./builtins"


const env = (...lines: string[]) => ["<env>", ...lines.map((line) => `  ${line}`), "</env>"].join("\n")

const PLATFORM = "Platform: win32"
const SHELL = "Shell: C:\soft\Git\bin\bash.exe"
const OFFLINE = 'MCP server "search" is configured but unavailable: connection refused.'
const AUTH = 'MCP server "search" is configured but unavailable: authentication required.'

describe("environmentUpdate", () => {
  test("a changed exception emits ONE line, not the whole block", () => {
    const update = environmentUpdate(env(PLATFORM, SHELL, OFFLINE), env(PLATFORM, SHELL, AUTH))
    expect(update).toContain("authentication required")
    expect(update).not.toContain(PLATFORM)
    expect(update).not.toContain("Shell:")
    expect(update.length).toBeLessThan(160)
  })

  test("an exception that CLEARS is reported, not silently omitted", () => {
    const update = environmentUpdate(env(PLATFORM, SHELL, OFFLINE), env(PLATFORM, SHELL))
    expect(update).toContain("No longer applies")
    expect(update).toContain("connection refused")
  })

  test("an exception that APPEARS is reported", () => {
    const update = environmentUpdate(env(PLATFORM, SHELL), env(PLATFORM, SHELL, OFFLINE))
    expect(update).toContain("connection refused")
    expect(update).not.toContain("No longer applies")
  })

  test("falls back to the full render when nothing line-level differs", () => {
    const update = environmentUpdate(env(PLATFORM, SHELL), `${env(PLATFORM, SHELL)}\n`)
    expect(update).toContain("is now:")
    expect(update).toContain(PLATFORM)
  })
})

test("core/environment is wired to the diff, not to a full re-render", () => {
  const source = readFileSync(new URL("./builtins.ts", import.meta.url), "utf8")
  expect(source, "the core/environment source moved — re-point this, do not delete it").toContain(
    'SystemContext.Key.make("core/environment")',
  )
  expect(source).toContain("update: (previous, current) => environmentUpdate(previous.rendered, current.rendered),")
  expect(source).toContain("equivalent: environmentEquivalent,")
  expect(source, "the old whole-block re-render must not come back for this key").not.toContain(
    'update: (_previous, environment) => ["The environment you are running in is now:"',
  )
})
