import { describe, expect, test } from "bun:test"
import path from "node:path"

const SOURCE = path.join(import.meta.dir, "officer-train.tsx")

const planGatedSpans = (text: string): readonly (readonly [number, number])[] => {
  const spans: [number, number][] = []
  const opener = "<Show when={plan()}>"
  let from = text.indexOf(opener)
  while (from !== -1) {
    let depth = 0
    const tags = /<Show\b|<\/Show>/g
    tags.lastIndex = from
    let end = text.length
    for (let match = tags.exec(text); match !== null; match = tags.exec(text)) {
      depth += match[0] === "</Show>" ? -1 : 1
      if (depth === 0) {
        end = match.index
        break
      }
    }
    spans.push([from, end])
    from = text.indexOf(opener, from + opener.length)
  }
  return spans
}

describe("an officer's genome is chosen before anything has trained it", () => {
  test("🔴 the genome controls are never hidden until a training plan exists", async () => {
    const text = await Bun.file(SOURCE).text()
    const spans = planGatedSpans(text)
    expect(spans.length).toBeGreaterThan(0)
    for (const action of ["officer-train-genome-edit", "officer-train-genome-choose", "officer-train-genome-example"]) {
      const at = text.indexOf(`data-action="${action}"`)
      expect(at).toBeGreaterThan(-1)
      expect(spans.filter(([start, end]) => at > start && at < end)).toEqual([])
    }
  })

  test("Train waits for a genome instead of failing after the press", async () => {
    const text = await Bun.file(SOURCE).text()
    expect(text).toMatch(/data-action="officer-train-now"[^>]*disabled=\{cannotStart\(\) \|\| noGenome\(\)\}/)
  })
})
