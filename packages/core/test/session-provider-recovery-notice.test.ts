import { expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

const source = fs.readFileSync(path.join(import.meta.dir, "../src/session/runner/llm.ts"), "utf8")

test("routine provider recovery is ONE folded nudge, not a synthetic notice plus a steer", () => {
  const start = source.indexOf("if (providerRecovery)")
  const end = source.indexOf("yield* maintenance.markChangesIncomplete", start)
  expect(start, "the provider-recovery branch moved; this ratchet needs re-pointing").toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  const recovery = source.slice(start, end)

  const collapsed = recovery.replace(/\s+/g, " ")
  expect(collapsed).toContain('type: "session-restarted"')
  expect(recovery.match(/deliverNudges\(/g) ?? [], "exactly one nudge is delivered").toHaveLength(1)
  expect(recovery).not.toContain("SessionEvent.Synthetic")
  expect(recovery).not.toContain("Recovery resumed this work")
  expect(recovery).not.toContain("Any in-flight tool")
  expect(recovery).not.toContain("Tool outcome unknown after process restart")
})
