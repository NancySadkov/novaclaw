import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { chatFor } from "@/apps/roster-live"

const here = dirname(fileURLToPath(import.meta.url))
const strip = readFileSync(join(here, "..", "components", "titlebar-tab-strip.tsx"), "utf8")

describe("agent tab session identity", () => {
  test("the strip asks the colleague which chat it is standing for", () => {
    expect(strip).toMatch(/chatFor\(/)
    expect(strip).toMatch(/colleagueChat\(\)\s*\?\?/)
  })

  test("the colleague's chat is what an agent tab reports, not a blank id", () => {
    const rows = [
      { id: "ses_old", agent: "nova", time: { created: 1 }, archived: 2 },
      { id: "ses_live", agent: "nova", time: { created: 5 } },
    ] as never
    expect(chatFor(rows, "nova")?.id).toBe("ses_live")
    expect(chatFor(rows, "nobody")).toBeUndefined()
  })

  test("the stub remains only as the fallback, never as the answer", () => {
    const stub = /id:\s*""/
    expect(stub.test(strip)).toBe(true)
    const answers = strip.match(/return\s*\(?\s*colleagueChat\(\)[\s\S]*?id:\s*""[^\n]*/g) ?? []
    expect(answers.length).toBe(1)
    expect(answers[0]).toMatch(/colleagueChat\(\)\s*\?\?/)
  })
})
