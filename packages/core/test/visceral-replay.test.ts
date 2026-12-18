import { describe, expect, test } from "bun:test"
import { DateTime } from "effect"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionNotice } from "@novaclaw/core/session/notice"
import { toLLMMessages } from "@novaclaw/core/session/runner/to-llm-message"
import { Visceral } from "@novaclaw/core/visceral"
import { Touch } from "@novaclaw/core/visceral/touch"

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
      text: "~touch 0.4 kiss_lips~ Success.",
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
    expect(parts).toContainEqual({ type: "text", text: "Hi, sweetheart. ~touch 0.4 kiss_lips~ Success." })
    expect(parts.filter((part) => part.type === "reasoning").map((part) => (part as { text: string }).text)).toEqual([
      "She kissed me.",
    ])
    expect(lowered().indexOf("Hi, sweetheart.")).toBeLessThan(lowered().indexOf("~touch 0.4 kiss_lips~"))
  })

  test("each record is replayed where it happened, so past replies never end in a stack of outcomes to copy", () => {
    const reasoning = (id: string, text: string) => SessionMessage.AssistantReasoning.make({ type: "reasoning", id, text, time: { created } })
    const text = (id: string, value: string) => SessionMessage.AssistantText.make({ type: "text", id, text: value })
    const spoken = SessionMessage.Assistant.make({
      id: SessionMessage.ID.make("msg_money"),
      type: "assistant",
      agent: "elara",
      model: MODEL,
      content: [
        reasoning("reasoning-0", "He wants money. ~emotion Determined~ All set. Plan it."),
        text("text-0", "Now we are talking."),
        reasoning(`${SessionNotice.VISCERAL_PART_PREFIX}0`, "~react 💰~ Done."),
        text("text-1", "\n\nI will find out what sells"),
        reasoning(`${SessionNotice.VISCERAL_PART_PREFIX}1`, "~emotion Calm~ It worked."),
        text("text-2", " and you decide."),
        reasoning(`${SessionNotice.VISCERAL_THOUGHT_PREFIX}2`, "~emotion Determined~ All set."),
      ],
      time: { created, completed: created },
    })
    const [message] = toLLMMessages([spoken], { id: "glm", provider: "xfield" } as never)
    const parts = (message as { content: readonly { type: string; text: string }[] }).content
    expect(parts.map((part) => [part.type, part.text])).toEqual([
      ["reasoning", "He wants money. ~emotion Determined~ All set. Plan it."],
      ["text", "~emotion Determined~ All set."],
      ["text", "Now we are talking. ~react 💰~ Done.\n\nI will find out what sells ~emotion Calm~ It worked. and you decide."],
    ])
  })
})

describe("the prompt says how a sensation arrives and that only the visceral touches", () => {
  const section = (flags: Partial<Visceral.Enabled>) => Visceral.promptSection(Visceral.enabled({ ...Visceral.NONE, ...flags }), "Nancy")!

  test("a sensation arrives mid-thought, so feel is never taught as something to write", () => {
    expect(section({ touch: Touch.PALETTE })).toContain("Touch to you arrives mid-thought as *")
    expect(section({ act: ["cover"] })).toContain("Events arrive mid-thought as *")
    for (const flags of [{ touch: Touch.PALETTE }, { act: ["cover"] }, { emotion: true }]) {
      expect(section(flags)).not.toContain("~feel")
      expect(section(flags)).not.toContain("feel result")
    }
  })

  test("the touch line says words alone touch nobody", () => {
    expect(section({ touch: Touch.PALETTE })).toContain("Words alone touch nobody")
  })
})
