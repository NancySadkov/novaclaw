import { describe, expect, test } from "bun:test"
import { DateTime } from "effect"
import { toLLMMessages } from "./to-llm-message"
import { SessionMessage } from "@novaclaw/core/session/message"

const created = DateTime.makeUnsafe(0)
const model = { id: "qwen", providerID: "dgx-spark" } as never

const switched = (id: string, type: "model-switched" | "agent-switched"): SessionMessage.Message =>
  ({
    id: SessionMessage.ID.make(`msg_${id}`),
    type,
    ...(type === "model-switched"
      ? { model: { providerID: "dgx-spark", id: "qwen" } }
      : { agent: "umbris" }),
    time: { created },
  }) as SessionMessage.Message

const user = (text: string, id = "u1"): SessionMessage.Message =>
  ({
    id: SessionMessage.ID.make(`msg_${id}`),
    type: "user",
    text,
    time: { created },
  }) as SessionMessage.Message

describe("a switch is bookkeeping, not conversation", () => {
  test("🔴 a model switch lowers to NOTHING the officer can read", () => {
    expect(toLLMMessages([switched("s1", "model-switched")], model)).toHaveLength(0)
  })

  test("🔴 and it does not survive by riding along inside a real turn", () => {
    const lowered = toLLMMessages(
      [user("do the thing"), switched("s1", "model-switched"), user("now finish it", "u2")],
      model,
    )
    expect(lowered.length).toBe(2)
    const text = JSON.stringify(lowered)
    expect(text).not.toContain("switch")
    expect(text).not.toContain("model-switched")
  })

  test("the same silence covers an officer switch, which is the same kind of bookkeeping", () => {
    expect(toLLMMessages([switched("s2", "agent-switched")], model)).toHaveLength(0)
  })
})
