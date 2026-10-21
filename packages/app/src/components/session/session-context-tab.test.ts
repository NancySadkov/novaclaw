import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const source = readFileSync(new URL("./session-context-tab.tsx", import.meta.url), "utf8")

test("the context manager exposes manual compaction", () => {
  expect(source).toContain('"context.compactions.compactNow"')
  expect(source).toContain("client.v2.session.compact({ sessionID })")
})

test("the system prompt container opts back into text selection", () => {
  expect(source).toContain("select-text overflow-x-auto rounded-md bg-v2-background-bg-layer-01")
})
