import { describe, expect, test } from "bun:test"
import { SessionStatusEvent } from "../src/session-status-event"

const classified: Record<SessionStatusEvent.Info["type"], boolean> = {
  idle: true,
  exited: true,
  busy: false,
  retry: false,
  waiting: false,
}

describe("SessionStatusEvent.settled", () => {
  test("classifies every status type, so a new one cannot be left out", () => {
    const literals = SessionStatusEvent.Info.members.map((member) => member.fields.type.literal)
    expect([...literals].sort() as string[]).toEqual(Object.keys(classified).sort())
    for (const literal of literals) expect(SessionStatusEvent.settled(literal)).toBe(classified[literal])
  })

  test("accepts a status object as well as its type", () => {
    expect(SessionStatusEvent.settled({ type: "exited" })).toBe(true)
    expect(SessionStatusEvent.settled({ type: "busy" })).toBe(false)
  })
})
