import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { CommunityObservation } from "@novaclaw/core/community/observation"


const sync = readFileSync(new URL("../src/community/sync.ts", import.meta.url), "utf8")
const handler = readFileSync(
  new URL("../../novaclaw/src/server/routes/instance/httpapi/handlers/community.ts", import.meta.url),
  "utf8",
)

describe("the outcomes CODE writes are named, not spelled", () => {
  test("🔴 every mechanical write site uses the vocabulary", () => {
    for (const source of [sync, handler]) {
      const literals = [...source.matchAll(/(?:outcome:|dealing\()\s*"([a-z-]+)"/g)].map((match) => match[1])
      expect(literals, "a mechanical outcome must come from CommunityObservation.Outcome").toEqual([])
    }
    expect(sync).toContain("CommunityObservation.Outcome.")
    expect(handler).toContain("CommunityObservation.Outcome.ANSWERED")
  })

  test("⚠️ and the control: the scan can SEE a bare literal", () => {
    const planted = 'yield* dealing("no-reply")'
    expect([...planted.matchAll(/(?:outcome:|dealing\()\s*"([a-z-]+)"/g)].map((m) => m[1])).toEqual(["no-reply"])
  })
})

describe("silence is distinguishable from a broken promise", () => {
  test("🔴 declining and not replying are SILENCE — §5(j)", () => {
    expect(CommunityObservation.SILENCE.has(CommunityObservation.Outcome.REFUSED)).toBe(true)
    expect(CommunityObservation.SILENCE.has(CommunityObservation.Outcome.NO_ANSWER)).toBe(true)
  })

  test("🔴 an answer that cannot be attributed is NOT silence", () => {
    expect(CommunityObservation.SILENCE.has(CommunityObservation.Outcome.UNSIGNED)).toBe(false)
    expect(CommunityObservation.SILENCE.has(CommunityObservation.Outcome.MISATTRIBUTED)).toBe(false)
    expect(CommunityObservation.SILENCE.has(CommunityObservation.Outcome.ANSWERED)).toBe(false)
  })

  test("⚠️ every mechanical outcome is classified, so a new one cannot default to 'not silence'", () => {
    const every = Object.values(CommunityObservation.Outcome)
    expect(every.sort()).toEqual(["answered", "answered-by-another", "no-answer", "refused", "unsigned-answer"])
    for (const outcome of every) expect(typeof CommunityObservation.SILENCE.has(outcome)).toBe("boolean")
  })
})
