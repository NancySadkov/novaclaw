import { expect, test } from "bun:test"
import { DateTime } from "effect"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionNotice } from "@novaclaw/core/session/notice"
import { SessionRunnerModel } from "@novaclaw/core/session/runner/model"
import { toLLMMessages } from "@novaclaw/core/session/runner/to-llm-message"
import { stripSerializedOutageNotices } from "@novaclaw/core/database/migration/20261020130000_outage_notices_leave_compaction_tails"

const NOTICE =
  "This turn ran on `qwen3.8-flash-next`. Your assigned model `cat-jam-free` could not be reached " +
  '(error: Generation returned HTTP 429: {"error":{"type":"server_error","message":"Upstream request failed: ' +
  'Rate limit exceeded. Please try again later."}}), so the harness is retrying it in the background and will ' +
  "return to it when it answers."

const synthetic = (id: string, text: string) =>
  SessionMessage.Synthetic.make({
    id: SessionMessage.ID.make(id),
    sessionID: "ses_outage" as never,
    type: "synthetic",
    text,
    time: { created: DateTime.makeUnsafe(1) },
  })

const outage = synthetic(`${SessionNotice.OUTAGE_PREFIX}abc`, NOTICE)
const ordinary = synthetic("msg_ordinary", "A note the agent should read.")

test("🔴 no renderer that feeds a model carries an outage notice: the prompt, the compaction input and its tail", () => {
  expect(SessionNotice.reachesModel(outage)).toBe(false)
  expect(SessionNotice.reachesModel(ordinary)).toBe(true)
  expect(toLLMMessages([outage], { id: "qwen", providerID: "local" } as never)).toEqual([])
  expect(SessionCompaction.serializeMessage(outage)).toBe("")
  expect(SessionCompaction.serializeMessage(outage, true)).toBe("")
  expect(SessionCompaction.serializeMessage(ordinary)).toBe("[Synthetic context]: A note the agent should read.")
})

test("the harness still knows it told the agent once, from the message itself rather than its rendering", () => {
  expect(SessionRunnerModel.outageAlreadyTold([outage], ["cat-jam-free"])).toBe(true)
  expect(SessionRunnerModel.outageAlreadyTold([outage], ["other-model"])).toBe(false)
  expect(SessionRunnerModel.outageAlreadyTold([synthetic("msg_plain", NOTICE)], ["cat-jam-free"])).toBe(false)
  expect(SessionRunnerModel.outageAlreadyTold([], ["cat-jam-free"])).toBe(false)
})

test("the migration strips both notice forms from a stored compaction tail and leaves everything around them", () => {
  const disabled =
    "This turn ran on `a`. Your assigned model `b` is switched off under Settings → Models, so it cannot serve " +
    "until you re-enable it there — no one else may."
  const tail = [
    "[Assistant]: Next in address order: 0x8C2C0.",
    `[Synthetic context]: ${NOTICE}`,
    "[Assistant tool call]: read({})",
    `[Synthetic context]: ${disabled}`,
    "[Tool result]: ok",
  ].join("\n\n")
  expect(stripSerializedOutageNotices(tail)).toBe(
    "[Assistant]: Next in address order: 0x8C2C0.\n\n[Assistant tool call]: read({})\n\n[Tool result]: ok",
  )
  const unrelated = "[Synthetic context]: This turn ran on a whim, the user wrote."
  expect(stripSerializedOutageNotices(unrelated)).toBe(unrelated)
})
