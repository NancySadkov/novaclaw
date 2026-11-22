import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

const here = import.meta.dirname
const AD_HOC = /PlatformProvider\s+value=\{\{/
const OWN_STORAGE = /storage:/

describe("a mounted test screen gets its platform from one place", () => {
  test("no test builds a platform inline without the server-kept storage every screen now needs", () => {
    const offenders = readdirSync(here)
      .filter((name) => /\.test\.tsx?$/.test(name))
      .filter((name) => {
        const source = readFileSync(path.join(here, name), "utf8")
        return AD_HOC.test(source) && !OWN_STORAGE.test(source)
      })
    expect(offenders).toEqual([])
  })
})
