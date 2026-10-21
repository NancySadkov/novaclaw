import { expect, test } from "bun:test"
import { dict as en } from "./en"

test("the compaction card names the phase, never a guessed model wait", () => {
  expect(en["ui.transcript.compacting.queued"]).toBeDefined()
  expect(en["ui.transcript.compacting.reading"]).toBeDefined()

  const sentences = Object.entries(en).filter(
    ([key, value]) => key.startsWith("ui.transcript.compact") && typeof value === "string",
  )
  for (const [key, value] of sentences)
    expect(value.toLowerCase(), `${key} still blames the model`).not.toContain("waiting for the model")
})
