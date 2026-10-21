import { describe, expect, test } from "bun:test"
import { ColleagueHop } from "@novaclaw/core/session/colleague-hop"
import { ColleagueStall } from "@novaclaw/core/session/colleague-stall"
import { STEER_PROVENANCE_PREFIX } from "@novaclaw/core/session/steer-provenance"


const peerTurn = (hops: number) => ({
  id: "msg_peer_1",
  type: "user" as const,
  text: "the ledger?",
  origin: { via: "agent", relation: "peer", label: "theron", hops },
})

const noticeTurn = () => ({
  id: ColleagueStall.noticeID({ asker: "aris", colleague: "theron", askedAt: 1234 }),
  type: "user" as const,
  text: "The message to theron you sent 31 minutes ago is still unanswered.",
})

const personTurn = () => ({ id: "msg_user_1", type: "user" as const, text: "carry on" })

describe("what a stall notice does to the chain", () => {
  test("🔴 a three-hop chain SURVIVES the notice landing on top of it", () => {
    expect(ColleagueHop.fromContext([peerTurn(3), noticeTurn()] as never)).toBe(3)
  })

  test("🔴 …and without the fix it read 0 — the control, stated as the bug", () => {
    expect(ColleagueHop.fromContext([peerTurn(3), personTurn()] as never)).toBe(0)
  })

  test("a REAL person still ends the chain — the notice fix must not break that", () => {
    expect(ColleagueHop.fromContext([peerTurn(4), personTurn(), noticeTurn()] as never)).toBe(0)
  })

  test("several notices in a row still do not reset it", () => {
    expect(ColleagueHop.fromContext([peerTurn(2), noticeTurn(), noticeTurn()] as never)).toBe(2)
  })

  test("a notice over an empty chat is still 0 — it invents no chain", () => {
    expect(ColleagueHop.fromContext([noticeTurn()] as never)).toBe(0)
  })
})

describe("recognising a notice", () => {
  test("the predicate matches what `noticeID` mints, and nothing else", () => {
    expect(ColleagueStall.isNotice(ColleagueStall.noticeID({ asker: "a", colleague: "b", askedAt: 1 }))).toBe(true)
    expect(ColleagueStall.isNotice("msg_in_aris_ses_theron_1")).toBe(false)
    expect(ColleagueStall.isNotice("msg_user_1")).toBe(false)
    expect(ColleagueStall.isNotice(undefined)).toBe(false)
  })

  test("⚠️ the prefix is the one `noticeID` actually uses", () => {
    expect(ColleagueStall.noticeID({ asker: "a", colleague: "b", askedAt: 1 })).toStartWith(
      ColleagueStall.NOTICE_PREFIX,
    )
  })
})

const steerTurn = () => ({ id: "msg_steer_1", type: "user" as const, text: `${STEER_PROVENANCE_PREFIX}wrap it up` })

describe("what a harness steer does to the chain", () => {
  test("🔴 a three-hop chain SURVIVES a steer landing on top of it", () => {
    expect(ColleagueHop.fromContext([peerTurn(3), steerTurn()] as never)).toBe(3)
  })

  test("⚠️ …and a REAL person still ends it — the steer fix must not break the reset", () => {
    expect(ColleagueHop.fromContext([peerTurn(3), steerTurn(), personTurn()] as never)).toBe(0)
  })

  test("a steer and a notice together still preserve the chain", () => {
    expect(ColleagueHop.fromContext([peerTurn(2), steerTurn(), noticeTurn()] as never)).toBe(2)
  })

  test("⚠️ an ordinary user turn whose text merely MENTIONS a steer is not one", () => {
    const quoting = { id: "msg_user_2", type: "user" as const, text: `I saw ${STEER_PROVENANCE_PREFIX} in the log` }
    expect(ColleagueHop.fromContext([peerTurn(3), quoting] as never)).toBe(0)
  })
})
