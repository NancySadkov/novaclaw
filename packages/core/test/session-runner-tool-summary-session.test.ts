import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"

const runner = () =>
  stripComments(readFileSync(path.join(import.meta.dir, "../src/session/runner/llm.ts"), "utf8"), "src/session/runner/llm.ts")

const toolSummaryBody = () => {
  const source = runner()
  const start = source.indexOf('const completeToolOutputSummary = Effect.fn("SessionRunner.toolOutputSummary")')
  const end = source.indexOf("const summarizeToolSettlement", start)
  expect(start, "completeToolOutputSummary anchor moved — repoint this scan").toBeGreaterThan(0)
  expect(end, "summarizeToolSettlement anchor moved — repoint this scan").toBeGreaterThan(start)
  return source.slice(start, end)
}

describe("the tool-output summary is admitted as the officer's session", () => {
  test("it runs on the turn's own seat through the scheduler", () => {
    const body = toolSummaryBody()
    expect(body).toContain("scheduler,")
    expect(body).toContain("seat,")
  })

  test("the same generate call carries the turn's model and guard", () => {
    const body = toolSummaryBody()
    const admission = body.indexOf("seat,")
    expect(body.indexOf("model,"), "the turn's model must reach the summary call").toBeGreaterThan(0)
    expect(body.indexOf("guard,"), "the turn's dispatch guard must reach the summary call").toBeGreaterThan(0)
    expect(body.indexOf("model,")).toBeLessThan(admission)
    expect(body.indexOf("guard,")).toBeLessThan(admission)
  })

  test("no hand-spelled owner/device literal remains beside the constructor", () => {
    const body = toolSummaryBody()
    expect(body).not.toContain('task: "tool-output-summary"')
    expect(body).not.toContain("ownerID:")
    expect(body).not.toContain("deviceKey:")
  })

  test("every compaction pass the runner starts must name its seat", () => {
    expect(runner()).toContain("input: SessionCompaction.Input & { readonly seat: SessionScheduler.AdmitInput }")
  })

  test("the exit review and the nudge judge run on the session's own prefix and seat", () => {
    const source = runner()
    for (const [name, next] of [
      ['const judgeNudge = Effect.fn("SessionRunner.nudgeJudge")', "const VOICE_HOLD_GRACE_MS = "],
      ['const auditExit = Effect.fn("SessionRunner.auditExit")', "const failInterruptedTools = "],
    ] as const) {
      const start = source.indexOf(name)
      const body = source.slice(start, source.indexOf(next, start))
      expect(start, `${name} anchor moved — repoint this scan`).toBeGreaterThan(0)
      expect(body).toContain("extendPrefix(prefix")
      expect(body).toContain("seat: prefix.seat")
      expect(body).toContain("guard: prefix.guard")
      expect(body).not.toContain("system:")
    }
  })

  test("no maintenance admission in the runner hand-spells its task literal", () => {
    const source = runner()
    for (const task of ["tool-output-summary", "compaction", "manual-compaction", "nudge-judge", "exit-audit"])
      expect(source, `a hand-spelled task: "${task}" re-derives the shared admission`).not.toContain(
        `task: "${task}"`,
      )
  })
})

describe("the maintenance service delegates its admission to the same constructor", () => {
  test("the shared binding stays, and the retired passes are not spelled back in", () => {
    const source = readFileSync(path.join(import.meta.dir, "../src/session/runner/maintenance.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1")
    expect(source).not.toContain('"memory-extract"')
    expect(source).not.toContain('"memory-link"')
    expect(source).not.toContain("maintenanceInput")
  })
})
