import { describe, expect, test } from "bun:test"
import type { SessionMessage, SessionMessageSynthetic } from "@novaclaw/sdk/v2"
import { FEEL_STEP, NUDGE_STEP, groupToolRuns } from "./tool-runs"
import { foldFaultRuns } from "./fault-runs"
import { foldNoticeRuns } from "./notice-runs"

const notice = (id: string, text = "The model stopped generating tokens for 800 seconds.", extra = {}): SessionMessageSynthetic =>
  ({
    id,
    type: "synthetic",
    text,
    time: { created: 1 },
    ...extra,
  }) as SessionMessageSynthetic

const folded = (messages: readonly SessionMessage[]) =>
  foldNoticeRuns(foldFaultRuns(groupToolRuns(messages)))

describe("foldNoticeRuns", () => {
  test("consecutive identical bare notices become one run with a retry count", () => {
    const rows = folded([notice("n1"), notice("n2"), notice("n3")])
    expect(rows.map((row) => row.kind)).toEqual(["notices"])
    const run = rows[0]!
    if (run.kind !== "notices") throw new Error("Missing notice run")
    expect(run.messages.map((message) => message.id)).toEqual(["n1", "n2", "n3"])
    expect(run.key).toBe("n:n1")
  })

  test("a felt touch is never folded into a notice run: each is a Feel step of the work", () => {
    const hug = "Oh... I feel Nancy just hugged me gently..."
    const rows = folded([notice("msg_felt_1", hug), notice("msg_felt_2", hug)])
    expect(rows.map((row) => row.kind)).toEqual(["tools"])
    expect(rows[0]?.kind === "tools" ? rows[0].steps : []).toEqual([FEEL_STEP, FEEL_STEP])
  })

  test("a lone notice keeps the render it has always had", () => {
    const rows = folded([notice("n1")])
    expect(rows.map((row) => row.kind)).toEqual(["message"])
  })

  test("different text starts a new run rather than merging", () => {
    const rows = folded([notice("n1"), notice("n2", "Something else happened."), notice("n3")])
    expect(rows.map((row) => row.kind)).toEqual(["message", "message", "message"])
  })

  test("a non-synthetic row breaks a run in two", () => {
    const peer = { id: "c1", type: "colleague", text: "check-in", time: { created: 2 } } as SessionMessage
    const rows = folded([notice("n1"), peer, notice("n2")])
    expect(rows.map((row) => row.kind)).toEqual(["message", "message", "message"])
  })

  test("a notice carrying a repair keeps its button and never folds", () => {
    const withRepair = notice("n2", "The model stopped generating tokens for 800 seconds.", {
      repair: { type: "unpin-device", device: "d" },
    })
    const rows = folded([notice("n1"), withRepair, notice("n3")])
    expect(rows.map((row) => row.kind)).toEqual(["message", "message", "message"])
  })

  test("notices that already render folded keep their own fold", () => {
    const stall = notice("msg_stall_abc", "The message is still unanswered.")
    const outage = notice("msg_outage_abc", "This turn ran on a substitute.")
    const rows = folded([stall, stall, outage, outage])
    expect(rows.map((row) => row.kind)).toEqual(["tools"])
    expect(rows[0]?.kind === "tools" ? rows[0].steps : []).toEqual([NUDGE_STEP, NUDGE_STEP, NUDGE_STEP, NUDGE_STEP])
  })
})
