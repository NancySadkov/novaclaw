import { describe, expect, test } from "bun:test"
import { SessionRecordEvent } from "../src/session-record-event"


describe("session record event schemas", () => {
  test("owns the record lifecycle definitions", () => {
    expect(SessionRecordEvent.Definitions.map((event) => event.type)).toEqual([
      "session.created",
      "session.updated",
      "session.deleted",
      "session.error",
    ])
    const durable = SessionRecordEvent.Definitions.filter((event) => event.durable !== undefined)
    expect(durable).toHaveLength(3)
    expect(durable.every((event) => event.durable?.aggregate === "sessionID")).toBe(true)
    expect(durable.every((event) => event.durable?.version === 2)).toBe(true)
  })

  test("owns the re-homed live vocabulary", () => {
    expect([SessionRecordEvent.Error.type]).toEqual(["session.error"])
  })
})
