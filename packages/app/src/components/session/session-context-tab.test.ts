import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const source = readFileSync(new URL("./session-context-tab.tsx", import.meta.url), "utf8")

test("the context manager exposes manual compaction", () => {
  expect(source).toContain('"context.compactions.compactNow"')
  expect(source).toContain("client.v2.session.compact({ sessionID })")
})

test("the system prompt container opts back into text selection", () => {
  expect(source).toMatch(/data-component="system-prompt-raw"\s+class="[^"]*\bselect-text\b[^"]*"/)
})

test("the system prompt is shown exactly as the model gets it, never rendered as Markdown", () => {
  expect(source).not.toContain("@novaclaw/session-ui/markdown")
  expect(source).toMatch(/<pre\s+data-component="system-prompt-raw"[\s\S]*?\{prompt\(\)\}\s*<\/pre>/)
})
