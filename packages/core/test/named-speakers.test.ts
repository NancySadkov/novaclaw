import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { LLM, Message, Model } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { OpenAIChat as OpenAIChatProtocol, speakerName } from "@novaclaw/llm/protocols/openai-chat"
import { NamedSpeakers } from "@novaclaw/core/session/runner/named-speakers"
import { configuredNamedSpeakers } from "@novaclaw/core/session/runner/model"
import { applySteerProvenance } from "@novaclaw/core/session/steer-provenance"

const speakers = { user: "Nancy", agent: "Elora" }

describe("naming who speaks", () => {
  test("the owner's messages carry the owner's name and the colleague's carry its own", () => {
    const named = NamedSpeakers.name([Message.user("Hi."), Message.assistant("Hello, Nancy."), Message.user("How are you?")], speakers)
    expect(named.map((message) => [message.role, message.name])).toEqual([
      ["user", "Nancy"],
      ["assistant", "Elora"],
      ["user", "Nancy"],
    ])
    expect(named[1]!.content).toEqual(Message.assistant("Hello, Nancy.").content)
  })

  test("what the harness says in the user's seat is not signed with the user's name", () => {
    const named = NamedSpeakers.name([Message.user(applySteerProvenance("Your reply was cut off.")), Message.user("Go on.")], speakers)
    expect(named.map((message) => message.name)).toEqual([undefined, "Nancy"])
  })

  test("a name is put on the wire in the form the chat format allows", () => {
    expect(speakerName("Elora")).toBe("Elora")
    expect(speakerName("  Mary Ann  ")).toBe("Mary_Ann")
    expect(speakerName("Zoë O'Neil")).toBe("Zoe_ONeil")
    expect(speakerName("x".repeat(90))).toHaveLength(64)
    expect(speakerName("Нэнси")).toBeUndefined()
    expect(speakerName(undefined)).toBeUndefined()
  })

  test("the model switch is read from the model's own settings and is off unless set", () => {
    expect(configuredNamedSpeakers({})).toBe(false)
    expect(configuredNamedSpeakers({ namedSpeakers: "yes" })).toBe(false)
    expect(configuredNamedSpeakers({ namedSpeakers: true })).toBe(true)
  })
})

describe("the request the model server receives", () => {
  const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
  const bodyOf = async (messages: Message[]) =>
    Effect.runSync(OpenAIChatProtocol.protocol.body.from(LLM.request({ model, system: [], messages }))) as unknown as {
      messages: { role: string; name?: string; content: unknown }[]
    }

  test("named messages carry `name` beside the unchanged role, and unnamed ones carry none", async () => {
    const named = await bodyOf(NamedSpeakers.name([Message.user("Hi."), Message.assistant("Hello."), Message.user("Bye.")], speakers))
    expect(named.messages.map((message) => [message.role, message.name])).toEqual([
      ["user", "Nancy"],
      ["assistant", "Elora"],
      ["user", "Nancy"],
    ])
    const plain = await bodyOf([Message.user("Hi."), Message.assistant("Hello."), Message.user("Bye.")])
    expect(plain.messages.every((message) => !("name" in message))).toBe(true)
  })
})
