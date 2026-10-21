import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const css = readFileSync(join(import.meta.dir, "native-transcript.css"), "utf8")

describe("the transcript has one axis", () => {
  test("the transcript root wraps long tokens and clips horizontal residue", () => {
    const root = css.slice(
      css.indexOf('[data-component="native-transcript"]'),
      css.indexOf("}", css.indexOf('[data-component="native-transcript"]')),
    )
    expect(root).toContain("min-width: 0")
    expect(root).toContain("overflow-x: clip")
    expect(root).toContain("overflow-wrap: anywhere")
  })

  test("no transcript element scrolls sideways", () => {
    expect(css).not.toContain("overflow-x: auto")
  })
})
