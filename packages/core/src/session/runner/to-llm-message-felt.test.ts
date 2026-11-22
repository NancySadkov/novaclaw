import { expect, test } from "bun:test"
import { DateTime } from "effect"
import { SessionMessage } from "../message"
import { FELT_PREFIX, FELT_TOOL, isFelt } from "../notice"
import { toLLMMessages } from "./to-llm-message"
import { Visceral } from "../../visceral"

const felt = SessionMessage.Synthetic.make({
  id: SessionMessage.ID.make(`${FELT_PREFIX}abc123`),
  sessionID: "ses_aris" as never,
  type: "synthetic",
  text: "Oh... I feel Nancy just hugged me gently...",
  time: { created: DateTime.makeUnsafe(1) },
})

test("a touch felt outside the thinking reaches the model as a compact feel tool result, in chat mode too", () => {
  expect(isFelt(felt.id)).toBe(true)
  for (const mode of ["agent", "chat"] as const) {
    const lowered = toLLMMessages([felt], { id: "deepseek", providerID: "deepseek" } as never, undefined, undefined, mode)
    expect(lowered.map((message) => message.role)).toEqual(["assistant", "tool"])
    const wire = JSON.stringify(lowered)
    expect(wire).toContain(`"name":"${FELT_TOOL}"`)
    expect(wire).toContain("Oh... I feel Nancy just hugged me gently...")
    expect(wire).not.toContain("harness note")
  }
})

test("a touch is written into the thinking unless the colleague is set to feel it as a tool, or the protocol cannot", () => {
  expect(Visceral.feelsInThought({ closable: true, arrival: "thought" })).toBe(true)
  expect(Visceral.feelsInThought({ closable: true, arrival: "tool" })).toBe(false)
  expect(Visceral.feelsInThought({ closable: false, arrival: "thought" })).toBe(false)
})

test("synthetic tool results reach the wire as plain text, not a quoted JSON string", () => {
  const lowered = toLLMMessages([felt], { id: "deepseek", providerID: "deepseek" } as never)
  const result = lowered[1]!.content[0] as { result: { type: string; value: unknown } }
  expect(result.result).toEqual({ type: "text", value: "Oh... I feel Nancy just hugged me gently..." })
})
