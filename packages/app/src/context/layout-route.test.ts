import { describe, expect, test } from "bun:test"
import { base64Encode } from "@novaclaw/core/util/encode"
import { currentRoute } from "./layout"

const server = base64Encode("http://127.0.0.1:4096")

describe("route parsing knows the agent address", () => {
  test("a colleague page parses to an AGENT route", () => {
    expect(currentRoute(`/server/${server}/agent/daedalus`, "")).toEqual({
      type: "agent",
      agentID: "daedalus",
      server: expect.any(String),
    })
  })

  test("a session page still parses to a SESSION route", () => {
    expect(currentRoute(`/server/${server}/session/ses_x`, "")).toEqual({
      type: "session",
      sessionId: "ses_x",
      server: expect.any(String),
    })
  })

  test("an agent id with a space survives the round trip", () => {
    const route = currentRoute(`/server/${server}/agent/Chief%20Architect`, "")
    expect(route).toMatchObject({ type: "agent", agentID: "Chief Architect" })
  })

  test("an unknown server page is still home", () => {
    expect(currentRoute("/nonsense", "")).toEqual({ type: "home" })
  })
})
