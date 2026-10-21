import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const timeline = readFileSync(join(import.meta.dir, "native-timeline.tsx"), "utf8")
const globalCss = readFileSync(join(import.meta.dir, "..", "..", "..", "index.css"), "utf8")

describe("the chat view has one axis", () => {
  test("the chat scroller clips the horizontal axis it never wants", () => {
    const scroller = timeline.slice(
      timeline.indexOf('data-component="native-timeline"') - 120,
      timeline.indexOf('data-component="native-timeline"'),
    )
    expect(scroller).toContain("overflow-y-auto")
    expect(scroller).toContain("overflow-x-hidden")
  })

  test("no surface in the shell may paint a horizontal scrollbar", () => {
    expect(globalCss).toContain("::-webkit-scrollbar:horizontal")
  })
})
