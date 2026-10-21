import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"

test("the runner dispatches every Nudge event family and pressure is absent from ambient context", () => {
  const runner = readFileSync(new URL("../src/session/runner/llm.ts", import.meta.url), "utf8")
  const builtins = readFileSync(new URL("../src/system-context/builtins.ts", import.meta.url), "utf8")

  expect(runner, "the dispatcher moved — re-point this test rather than deleting the reachability check").toContain(
    'Effect.fn("SessionRunner.deliverNudges")',
  )
  expect(runner.match(/type: "compaction"/g)?.length).toBe(1)
  expect(runner.match(/attemptCompaction\(\s*prepared,/g)?.length).toBe(3)
  expect(runner).toContain('type: "tool"')
  expect(runner).toContain('type: "clock"')
  expect(runner).toContain('type: "resource"')
  expect(runner).toContain("resourcePressure.level()")
  expect(runner).toContain("Nudge.fileEditEvents(files, location.root,")
  expect(runner).toContain('type: "step-tokens"')
  expect(runner).toContain("stepSettlement.channels")
  expect(builtins).not.toContain("ResourcePressureContext")
})
