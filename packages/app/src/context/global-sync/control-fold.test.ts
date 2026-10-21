import { describe, expect, test } from "bun:test"
import type { SessionV2Info as Session } from "@novaclaw/sdk/v2/client"
import { applyControlPatch, controlPatch } from "./control-fold"


const envelope = (type: string, properties: Record<string, unknown>) => ({ type, properties })

describe("controlPatch", () => {
  test("folds the short Chat posture into the live session record", () => {
    expect(
      controlPatch(envelope("session.next.feature.switched", { sessionID: "s", feature: "shortChat", enabled: true })),
    ).toEqual({ sessionID: "s", patch: { shortChat: true } })
  })
  test("maps every switch event onto its record field", () => {
    expect(controlPatch(envelope("session.next.agent.switched", { sessionID: "s", agent: "review" }))).toEqual({
      sessionID: "s",
      patch: { agent: "review" },
    })
    expect(
      controlPatch(envelope("session.next.model.switched", { sessionID: "s", model: { id: "m", providerID: "p" } })),
    ).toEqual({ sessionID: "s", patch: { model: { id: "m", providerID: "p" } } })
    expect(
      controlPatch(envelope("session.next.responder.switched", { sessionID: "s", responder: "operator" })),
    ).toEqual({ sessionID: "s", patch: { responder: "operator" } })
    expect(controlPatch(envelope("session.next.mode.switched", { sessionID: "s", permissionMode: "bypass" }))).toEqual({
      sessionID: "s",
      patch: { permissionMode: "bypass" },
    })
    expect(
      controlPatch(envelope("session.next.strict.switched", { sessionID: "s", strict: { enabled: true } })),
    ).toEqual({ sessionID: "s", patch: { strict: { enabled: true } } })
    expect(
      controlPatch(envelope("session.next.feature.switched", { sessionID: "s", feature: "quality", enabled: true })),
    ).toEqual({ sessionID: "s", patch: { quality: true } })
    expect(
      controlPatch(envelope("session.next.type.switched", { sessionID: "s", sessionType: "goal-oriented" })),
    ).toEqual({ sessionID: "s", patch: { type: "goal-oriented" } })
    expect(controlPatch(envelope("session.next.moved", { sessionID: "s", location: { directory: "C:\\x" } }))).toEqual({
      sessionID: "s",
      patch: { location: { directory: "C:\\x" }, subpath: undefined },
    })
    expect(
      controlPatch(
        envelope("session.next.moved", { sessionID: "s", location: { directory: "C:\\x" }, subdirectory: "sub" }),
      ),
    ).toEqual({ sessionID: "s", patch: { location: { directory: "C:\\x" }, subpath: "sub" } })
  })

  test("null clears map to undefined (field goes absent, matching a fresh server read)", () => {
    expect(controlPatch(envelope("session.next.strict.switched", { sessionID: "s", strict: null }))?.patch).toEqual({
      strict: undefined,
    })
    expect(
      controlPatch(envelope("session.next.feature.switched", { sessionID: "s", feature: "affective", enabled: null }))
        ?.patch,
    ).toEqual({ affective: undefined })
  })

  test("🔴 the provider-attempt latch is set AND cleared on the record", () => {
    const recovery = { attemptID: "evt_1", assistantMessageID: "msg_1", toolProtocol: false }
    expect(
      controlPatch(envelope("session.next.provider-attempt.started", { sessionID: "s", recovery })),
    ).toEqual({ sessionID: "s", patch: { providerRecovery: recovery } })
    for (const type of ["session.next.provider-attempt.settled", "session.next.provider-attempt.abandoned"])
      expect(controlPatch(envelope(type, { sessionID: "s", attemptID: "evt_1" })), type).toEqual({
        sessionID: "s",
        patch: { providerRecovery: undefined },
      })
  })

  test("🔴 a settled attempt leaves NO latch on the record the dock reads", () => {
    const draft = { id: "s" } as unknown as Session
    const started = controlPatch(
      envelope("session.next.provider-attempt.started", {
        sessionID: "s",
        recovery: { attemptID: "evt_1", assistantMessageID: "msg_1", toolProtocol: false },
      }),
    )!
    applyControlPatch(draft, started.patch)
    expect((draft as Record<string, unknown>).providerRecovery, "set while the attempt runs").toBeDefined()

    const settled = controlPatch(
      envelope("session.next.provider-attempt.settled", { sessionID: "s", attemptID: "evt_1" }),
    )!
    applyControlPatch(draft, settled.patch)
    expect("providerRecovery" in draft, "cleared the moment it settles").toBe(false)
  })

  test("ignores non-control events, unknown features, and missing sessionIDs", () => {
    expect(controlPatch(envelope("session.next.prompted", { sessionID: "s" }))).toBeUndefined()
    expect(controlPatch(envelope("session.updated", { info: {} }))).toBeUndefined()
    expect(
      controlPatch(envelope("session.next.feature.switched", { sessionID: "s", feature: "bogus" })),
    ).toBeUndefined()
    expect(controlPatch(envelope("session.next.agent.switched", { agent: "x" }))).toBeUndefined()
  })
})

describe("applyControlPatch", () => {
  test("sets fields and DELETES cleared ones off the draft", () => {
    const draft = { id: "s", strict: { enabled: true }, quality: true } as unknown as Session
    applyControlPatch(draft, { strict: undefined, quality: false, agent: "review" })
    expect("strict" in draft).toBe(false)
    expect((draft as Record<string, unknown>).quality).toBe(false)
    expect((draft as Record<string, unknown>).agent).toBe("review")
  })
})
