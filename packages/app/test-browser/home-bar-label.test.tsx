import { describe, expect, test } from "bun:test"
import { dict } from "@/i18n/en"
import { resolveTranslation } from "@/i18n/resolve"

describe("the home bar's label", () => {
  const label = (name: string) =>
    resolveTranslation(dict as never, dict as never, "home.newAgent.placeholder", { name })

  test("a roster name renders as the owner asked, with the proper noun intact", () => {
    expect(label("Nova")).toBe("Ask Nova anything...")
  })

  test("🔴 a user who RENAMED their CEO is greeted by that name, not by the id `nova`", () => {
    expect(label("nova")).not.toBe("Ask Nova anything...")
    expect(label("Wren")).toBe("Ask Wren anything...")
    expect(label("Wren")).not.toContain("nova")
  })

  test("an unfilled placeholder is never shown — the fallback chain reaches the id", () => {
    const empty = label("")
    expect(empty).toBe("Ask  anything...")
    expect(empty).not.toContain("{{")
    expect(label("nova")).not.toContain("{{")
  })

  test("the retired anonymous agents cannot appear in it", () => {
    for (const retired of ["build", "plan"]) {
      expect(label(retired)).not.toBe("Ask Nova anything...")
      expect(label(retired)).toContain(retired)
    }
  })
})
