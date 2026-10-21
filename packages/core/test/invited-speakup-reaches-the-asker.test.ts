import { describe, expect, test } from "bun:test"
import { ColleagueBound } from "@novaclaw/core/session/colleague-bound"


const ROOM = ["aris", "theron", "kallias"]

describe("a bystander answering the room", () => {
  test("🔴 reaches the ORIGINATOR, who is on the path", () => {
    expect(ColleagueBound.closesCycle({ path: ["aris", "theron"], target: "aris", answering: false, room: ROOM })).toBe(
      false,
    )
  })

  test("🔴 …and without the room it was refused as a cycle — the control", () => {
    expect(ColleagueBound.closesCycle({ path: ["aris", "theron"], target: "aris", answering: false })).toBe(true)
  })

  test("every current participant is answerable, not just the asker", () => {
    for (const target of ROOM)
      expect(ColleagueBound.closesCycle({ path: ROOM, target, answering: false, room: ROOM })).toBe(false)
  })

  test("⚠️ someone OUTSIDE the room is still a cycle", () => {
    expect(
      ColleagueBound.closesCycle({ path: ["aris", "pictor"], target: "pictor", answering: false, room: ROOM }),
    ).toBe(true)
  })

  test("⚠️ an ordinary 1:1 chain is unchanged when there is no room", () => {
    expect(ColleagueBound.closesCycle({ path: ["aris", "theron"], target: "theron", answering: false })).toBe(true)
    expect(ColleagueBound.closesCycle({ path: ["aris"], target: "theron", answering: false })).toBe(false)
  })

  test("answering still short-circuits, room or not", () => {
    expect(ColleagueBound.closesCycle({ path: ["aris"], target: "aris", answering: true })).toBe(false)
  })

  test("⚠️ the room exempts the CYCLE rule only — the hop cap is untouched", () => {
    expect(ColleagueBound.exceedsHopCap(ColleagueBound.HOP_CAP + 1)).toBe(true)
  })
})
