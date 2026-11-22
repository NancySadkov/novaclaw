import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"

const SRC = path.join(import.meta.dir, "..", "src")

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sources(full)
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : []
  })

const scan = sources(SRC).map((file) => {
  const label = path.relative(SRC, file).split(path.sep).join("/")
  return { label, text: stripComments(readFileSync(file, "utf8"), label) }
})

describe("a thinking budget is enforced on the generated thought, never by telling the model server", () => {
  test("🔴 no source writes a server-side thinking switch", () => {
    const writers = scan
      .filter((file) => /enable_thinking\s*:\s*false|thinking_budget_tokens|reasoning_budget\s*:/.test(file.text))
      .map((file) => file.label)
    expect(writers).toEqual([])
  })

  test("🔴 the native switch is only for hosted APIs, and only where a session's budget is zero", () => {
    const callers = scan
      .filter((file) => file.text.includes("ProviderDispatch.withoutHostedReasoning("))
      .map((file) => file.label)
      .sort()
    expect(callers).toEqual(["session/runner/llm.ts", "session/runner/strict-drain.ts"])
    for (const label of callers) {
      const text = scan.find((file) => file.label === label)!.text
      expect(text).toMatch(/reasoningBudget === 0 \? ProviderDispatch\.withoutHostedReasoning\(ordinaryRequest\) : ordinaryRequest/)
    }
    const dispatch = scan.find((file) => file.label === "session/runner/provider-dispatch.ts")!.text
    expect(dispatch).toContain("if (CloseThinking.closable(request)) return request")
  })

  test("a zero budget closes thinking in the reply", () => {
    const shortAnswer = scan.find((file) => file.label === "session/runner/short-answer.ts")!.text
    const compaction = scan.find((file) => file.label === "session/compaction.ts")!.text
    const budget = scan.find((file) => file.label === "session/runner/reasoning-budget.ts")!.text
    expect(shortAnswer).toContain("ProviderDispatch.answerNow(asked)")
    expect(compaction).toContain("ProviderDispatch.answerNow(input.request)")
    expect(budget).toContain("CloseThinking.continuing(opening, state.think")
  })
})
