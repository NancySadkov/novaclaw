import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dict as en } from "@/i18n/en"


const source = readFileSync(new URL("./community-network.tsx", import.meta.url), "utf8")

const copy = Object.entries(en)
  .filter(([key]) => key.startsWith("community."))
  .map(([, value]) => value)
  .join(String.fromCharCode(10))

describe("the status line", () => {
  test("🔴 says peers are KNOWN, not connected", () => {
    expect(copy.length, "the community keys must exist, or every assertion here is vacuous").toBeGreaterThan(1000)
    expect(copy).toContain("Ready —")
    expect(copy, "the count is qualified as KNOWN, not as reached").toContain("peers known")
    expect(copy, "nothing here is a connection — the transport dials out").not.toContain("Connected ·")
  })

  test("⚠️ the three not-online states stay distinguishable", () => {
    expect(copy).toContain("Offline mode is on")
    expect(copy).toContain("add someone with an address")
    expect(copy).toContain("Checking…")
  })

  test("⚠️ and the control: this reads the RENDERED copy, not the comments", () => {
    expect(source, "the fixture must contain comments to strip").toContain("/*")
    expect(copy).not.toContain("the sort of small lie this UI is not allowed to tell")
  })
})
