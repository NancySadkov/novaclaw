import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const RUNNER = path.join(import.meta.dir, "..", "src", "session", "runner", "llm.ts")

test("🔴 every turn phase the runner starts has an end or a discard: an open phase is what the receipt shows forever", () => {
  const source = readFileSync(RUNNER, "utf8")
  const started = new Set([...source.matchAll(/timingStart\("([a-z-]+)"\)/g)].map((match) => match[1]!))
  const closed = new Set(
    [...source.matchAll(/(?:timingEnd|timing\.discard|timing\.end)\("([a-z-]+)"\)/g)].map((match) => match[1]!),
  )
  const unowned = [...started].filter((phase) => !closed.has(phase))
  expect(unowned).toEqual([])
})
