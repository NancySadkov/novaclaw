import { describe, expect, test } from "bun:test"
import { ColleagueHop } from "@novaclaw/core/session/colleague-hop"
import type { SessionMessage } from "@novaclaw/core/session/message"


const user = (over: Record<string, unknown> = {}): SessionMessage.Message =>
  ({ type: "user", text: "hello", ...over }) as unknown as SessionMessage.Message

const assistant = (): SessionMessage.Message => ({ type: "assistant", text: "hi" }) as unknown as SessionMessage.Message

const peer = (hops: number): Record<string, unknown> => ({ origin: { via: "agent", relation: "peer", hops } })

describe("how deep this turn is", () => {
  test("no messages is hop zero", () => {
    expect(ColleagueHop.fromContext([])).toBe(0)
  })

  test("a person's turn is hop zero", () => {
    expect(ColleagueHop.fromContext([user()])).toBe(0)
  })

  test("a peer turn reports the depth it was stamped with", () => {
    expect(ColleagueHop.fromContext([user(peer(3))])).toBe(3)
  })

  test("the NEWEST peer turn wins — depths are absolute, not additive", () => {
    expect(ColleagueHop.fromContext([user(peer(1)), assistant(), user(peer(2))])).toBe(2)
  })

  test("🔴 a person speaking RESETS the chain", () => {
    expect(ColleagueHop.fromContext([user(peer(4)), assistant(), user()])).toBe(0)
  })

  test("a peer origin with no hops is zero, not unknown", () => {
    expect(ColleagueHop.fromContext([user({ origin: { via: "agent", relation: "peer" } })])).toBe(0)
  })

  test("a non-agent origin is a person — messenger traffic does not carry a chain", () => {
    expect(ColleagueHop.fromContext([user({ origin: { via: "messenger", driver: "telegram" } })])).toBe(0)
  })

  test("assistant turns are skipped, not counted", () => {
    expect(ColleagueHop.fromContext([user(peer(2)), assistant(), assistant()])).toBe(2)
  })
})
