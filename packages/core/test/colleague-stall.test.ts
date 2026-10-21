import { describe, expect, test } from "bun:test"
import { ColleagueStall } from "@novaclaw/core/session/colleague-stall"


const CHAT_OF = { aris: "ses_aris", theron: "ses_theron", kallias: "ses_kallias" }
const AGENT_OF = { ses_aris: "aris", ses_theron: "theron", ses_kallias: "kallias" }
const CHAT_BORN_AT = { aris: 0, theron: 0, kallias: 0 }
const MINUTE = 60_000
const find = (input: {
  landed: ColleagueStall.Landed[]
  now: number
  after?: number
  born?: Record<string, number>
}) =>
  ColleagueStall.stalled({
    ...input,
    agentOf: AGENT_OF,
    chatOf: CHAT_OF,
    chatBornAt: { ...CHAT_BORN_AT, ...input.born },
  })

describe("which asks have gone unanswered", () => {
  test("a fresh ask is not a stall", () => {
    expect(find({ landed: [{ sessionID: "ses_theron", from: "aris", at: 0 }], now: 5 * MINUTE })).toEqual([])
  })

  test("🔴 an old ask with no reply is reported, naming both sides", () => {
    expect(find({ landed: [{ sessionID: "ses_theron", from: "aris", at: 0 }], now: 40 * MINUTE })).toEqual([
      { asker: "aris", colleague: "theron", askedAt: 0 },
    ])
  })

  test("an ANSWERED ask is never reported, however old", () => {
    const landed = [
      { sessionID: "ses_theron", from: "aris", at: 0 },
      { sessionID: "ses_aris", from: "theron", at: 2 * MINUTE },
    ]
    expect(find({ landed, now: 10 * 60 * MINUTE })).toEqual([])
  })

  test("⚠️ ANY later message from that colleague counts as an answer", () => {
    const landed = [
      { sessionID: "ses_theron", from: "aris", at: 0 },
      { sessionID: "ses_aris", from: "theron", at: MINUTE },
    ]
    expect(find({ landed, now: 90 * MINUTE })).toEqual([])
  })

  test("a reply that arrived BEFORE the ask does not silence it", () => {
    const landed = [
      { sessionID: "ses_aris", from: "theron", at: 0 },
      { sessionID: "ses_aris", from: "kallias", at: 5 * MINUTE },
      { sessionID: "ses_theron", from: "aris", at: 10 * MINUTE },
    ]
    expect(find({ landed, now: 60 * MINUTE })).toContainEqual({
      asker: "aris",
      colleague: "theron",
      askedAt: 10 * MINUTE,
    })
  })

  test("a reply from someone ELSE does not answer it", () => {
    const landed = [
      { sessionID: "ses_theron", from: "aris", at: 0 },
      { sessionID: "ses_aris", from: "kallias", at: MINUTE },
    ]
    expect(find({ landed, now: 60 * MINUTE })).toContainEqual({ asker: "aris", colleague: "theron", askedAt: 0 })
  })

  test("an asker with no chat is skipped — there is nowhere to tell it", () => {
    expect(
      ColleagueStall.stalled({
        landed: [{ sessionID: "ses_theron", from: "ghost", at: 0 }],
        agentOf: AGENT_OF,
        chatOf: CHAT_OF,
        chatBornAt: CHAT_BORN_AT,
        now: 60 * MINUTE,
      }),
    ).toEqual([])
  })

  test("🔴 an ask from BEFORE the asker's current chat is not outstanding in it", () => {
    const landed = [{ sessionID: "ses_theron", from: "aris", at: 20 * MINUTE }]
    expect(find({ landed, now: 60 * MINUTE, born: { aris: 30 * MINUTE } })).toEqual([])
    expect(find({ landed, now: 60 * MINUTE, born: { aris: 10 * MINUTE } })).toEqual([
      { asker: "aris", colleague: "theron", askedAt: 20 * MINUTE },
    ])
  })

  test("several outstanding asks are each reported", () => {
    const landed = [
      { sessionID: "ses_theron", from: "aris", at: 0 },
      { sessionID: "ses_kallias", from: "aris", at: MINUTE },
    ]
    expect(
      find({ landed, now: 60 * MINUTE })
        .map((s) => s.colleague)
        .sort(),
    ).toEqual(["kallias", "theron"])
  })

  test("🔴 MANY unanswered asks to ONE colleague are told ONCE, anchored on the oldest", () => {
    const landed = [
      { sessionID: "ses_theron", from: "aris", at: 0 },
      { sessionID: "ses_theron", from: "aris", at: 20 * MINUTE },
      { sessionID: "ses_theron", from: "aris", at: 25 * MINUTE },
    ]
    expect(find({ landed, now: 60 * MINUTE })).toEqual([{ asker: "aris", colleague: "theron", askedAt: 0 }])
  })
})

describe("telling the asker exactly once", () => {
  test("🔴 the notice id is DERIVED from the ask, so a second attempt collides", () => {
    const ask = { asker: "aris", colleague: "theron", askedAt: 1234 }
    expect(ColleagueStall.noticeID(ask)).toBe(ColleagueStall.noticeID({ ...ask }))
    expect(ColleagueStall.noticeID(ask)).toStartWith("msg_")
  })

  test("🔴 the id is the PAIR — a moving anchor can never re-notice the same colleague", () => {
    expect(ColleagueStall.noticeID({ asker: "aris", colleague: "theron", askedAt: 1 })).toBe(
      ColleagueStall.noticeID({ asker: "aris", colleague: "theron", askedAt: 2 }),
    )
    expect(ColleagueStall.noticeID({ asker: "aris", colleague: "theron", askedAt: 1 })).not.toBe(
      ColleagueStall.noticeID({ asker: "aris", colleague: "kallias", askedAt: 1 }),
    )
  })

  test("the notice carries the colleague id and the ACTUAL wait, interpolated", () => {
    expect(ColleagueStall.notice({ asker: "aris", colleague: "theron", askedAt: 0, minutes: 31 })).toBe(
      "The message to theron you sent 31 minutes ago is still unanswered. " +
        "If you promised this answer to someone, report back, then ask again, do it yourself, or tell " +
        "your superior it is outstanding.",
    )
  })

  test("the threshold is a CEILING, not an estimate of a healthy reply", () => {
    expect(ColleagueStall.AFTER_MS).toBeGreaterThanOrEqual(30 * MINUTE)
  })
})
