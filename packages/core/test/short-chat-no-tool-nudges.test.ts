import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { ShortChat } from "../src/session/runner/short-chat"


const source = (relative: string) => readFileSync(path.join(import.meta.dir, relative), "utf8")

describe("the premise: a pure Chat session has no tool horizon", () => {
  test("every tool name is withdrawn under shortChat — the offeredTools gate cannot rot silently", () => {
    for (const name of ["bash", "read", "write", "edit", "glob", "grep", "spawn", "colleague", "kb", "self"])
      expect(ShortChat.offered(true, name)).toBe(false)
    expect(ShortChat.permissionRules(true)).toEqual([{ action: "*", resource: "*", effect: "deny" }])
    expect(ShortChat.offered(undefined, "bash")).toBe(true)
    expect(ShortChat.offered(false, "bash")).toBe(true)
  })
})

describe("the gates: no tool-call nudge reaches a tool-less turn", () => {
  const runner = source("../src/session/runner/llm.ts")

  test("the announced-tool recovery is gated on the turn's tool horizon", () => {
    expect(runner).toContain("const finishAnnounced = toolHorizon && announcedToolButCalledNone(context)")
    expect(runner).toContain("const toolHorizon = result.offeredTools.length > 0")
  })

  test("the textual-call recovery is gated on the same fact", () => {
    expect(runner).toContain("if (!textualNudged && toolHorizon) {")
  })

  test("the QE-A provision nudge respects shortChat, as qualityOn already did", () => {
    expect(runner).toContain(
      "!ShortChat.enabled(handoff.shortChat) &&\n        (handoff.quality ?? entryHarness.quality.enabled) &&",
    )
  })
})
