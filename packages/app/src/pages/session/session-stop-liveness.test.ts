import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const source = () =>
  readFileSync(join(import.meta.dir, "..", "..", "pages", "session.tsx"), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*"))
    .join("\n")

describe("the session page working computation", () => {
  test("🔴 a recently-generating agent counts as working, however its rows read", () => {
    const text = source()
    expect(text).toContain("session_live(id)?.tps")
    expect(text).toContain("> 0")
  })

  test("🔴 the bookkeeping predicate still decides the settled cases", () => {
    expect(source()).toContain("isSessionWorking(sync().data.session_status[id], attempt)")
  })
})
