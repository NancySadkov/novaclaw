import { describe, expect, test } from "bun:test"
import { DateTime } from "effect"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionNotice } from "@novaclaw/core/session/notice"
import { toLLMMessages } from "@novaclaw/core/session/runner/to-llm-message"
import { Visceral } from "@novaclaw/core/visceral"

const created = DateTime.makeUnsafe(0)
const MODEL = { id: ModelV2.ID.make("glm"), providerID: ProviderV2.ID.make("xfield") }

const reply = SessionMessage.Assistant.make({
  id: SessionMessage.ID.make("msg_kissed_back"),
  type: "assistant",
  agent: "elara",
  model: MODEL,
  content: [
    SessionMessage.AssistantReasoning.make({ type: "reasoning", id: "reasoning-0", text: "She kissed me.", time: { created } }),
    SessionMessage.AssistantText.make({ type: "text", id: "text-0", text: "Hi, sweetheart." }),
    SessionMessage.AssistantReasoning.make({
      type: "reasoning",
      id: `${SessionNotice.VISCERAL_PART_PREFIX}0`,
      text: "~touch 0.4 kiss_lips~ ~result touched~",
      time: { created },
    }),
  ],
  time: { created, completed: created },
})

const lowered = () => JSON.stringify(toLLMMessages([reply], { id: "glm", provider: "xfield" } as never))

describe("a colleague sees its own past viscerals", () => {
  test("a visceral it wrote is replayed as reply text, which providers keep, not as reasoning, which they drop", () => {
    const parts = toLLMMessages([reply], { id: "glm", provider: "xfield" } as never).flatMap((message) =>
      Array.isArray(message.content) ? message.content : [],
    )
    expect(parts).toContainEqual({ type: "text", text: "~touch 0.4 kiss_lips~ ~result touched~" })
    expect(parts.filter((part) => part.type === "reasoning").map((part) => (part as { text: string }).text)).toEqual([
      "She kissed me.",
    ])
    expect(lowered().indexOf("Hi, sweetheart.")).toBeLessThan(lowered().indexOf("~touch 0.4 kiss_lips~"))
  })
})

describe("the prompt explains feel and that only the visceral touches", () => {
  const section = (flags: Partial<Visceral.Enabled>) => Visceral.promptSection(Visceral.enabled({ ...Visceral.NONE, ...flags }), "tilde", "Nancy")!

  test("feel is listed, as never yours to write, whenever the colleague can sense", () => {
    expect(section({ touch: true })).toContain("`~feel` is never yours to write")
    expect(section({ act: ["cover"] })).toContain("`~feel` is never yours to write")
    expect(section({ emotion: true })).not.toContain("feel` is never")
  })

  test("the touch line says words alone touch nobody", () => {
    expect(section({ touch: true })).toContain("Describing a touch in words touches nobody.")
  })
})
