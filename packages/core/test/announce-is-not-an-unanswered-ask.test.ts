import { describe, expect, test } from "bun:test"
import { ColleagueStall } from "@novaclaw/core/session/colleague-stall"


const CHAT_OF = { aris: "ses_aris", theron: "ses_theron", kallias: "ses_kallias" }
const AGENT_OF = { ses_aris: "aris", ses_theron: "theron", ses_kallias: "kallias" }
const MINUTE = 60_000
const find = (landed: ColleagueStall.Landed[]) =>
  ColleagueStall.stalled({
    landed,
    agentOf: AGENT_OF,
    chatOf: CHAT_OF,
    chatBornAt: { aris: 0, theron: 0, kallias: 0 },
    now: 90 * MINUTE,
  })

describe("a three-party room", () => {
  test("🔴 a bystander's silence is NOT a stall", () => {
    const landed: ColleagueStall.Landed[] = [
      { sessionID: "ses_theron", from: "aris", at: 0 },
      { sessionID: "ses_kallias", from: "aris", at: 0 },
      { sessionID: "ses_aris", from: "theron", at: 5 * MINUTE },
      { sessionID: "ses_kallias", from: "theron", at: 5 * MINUTE, announce: true },
    ]
    expect(find(landed).map((s) => `${s.asker}->${s.colleague}`)).toEqual(["aris->kallias"])
  })

  test("🔴 …and without the mark, theron is falsely reported as stalled BY kallias", () => {
    const landed: ColleagueStall.Landed[] = [
      { sessionID: "ses_theron", from: "aris", at: 0 },
      { sessionID: "ses_kallias", from: "aris", at: 0 },
      { sessionID: "ses_aris", from: "theron", at: 5 * MINUTE },
      { sessionID: "ses_kallias", from: "theron", at: 5 * MINUTE },
    ]
    expect(find(landed).map((s) => `${s.asker}->${s.colleague}`)).toContain("theron->kallias")
  })

  test("a REAL ask to the same bystander is still reported", () => {
    const landed: ColleagueStall.Landed[] = [
      { sessionID: "ses_kallias", from: "theron", at: 5 * MINUTE, announce: true },
      { sessionID: "ses_kallias", from: "theron", at: 10 * MINUTE },
    ]
    expect(find(landed).map((s) => `${s.asker}->${s.colleague}`)).toContain("theron->kallias")
  })

  test("an ordinary 1:1 ask is untouched by the field's existence", () => {
    expect(find([{ sessionID: "ses_theron", from: "aris", at: 0 }])).toEqual([
      { asker: "aris", colleague: "theron", askedAt: 0 },
    ])
  })

  test("⚠️ absent means a REAL hand-off, so every message written before the field reads as an ask", () => {
    const landed: ColleagueStall.Landed[] = [{ sessionID: "ses_theron", from: "aris", at: 0, announce: undefined }]
    expect(find(landed).length).toBe(1)
  })
})
