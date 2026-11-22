import { beforeEach, describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLMEvent, Model, type LLMClientShape, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { ContinuationProbe } from "@novaclaw/core/session/runner/continuation-probe"

const model = Model.make({ id: "probed", provider: "fake", route: OpenAIChat.route })

const answering = (events: LLMEvent[] | "fail") => {
  const asked: LLMRequest[] = []
  const llm = {
    stream: (request: LLMRequest) => {
      asked.push(request)
      return events === "fail" ? Stream.fail(new Error("down") as never) : Stream.fromIterable(events)
    },
  } as unknown as LLMClientShape
  return { llm, asked }
}

const probe = (llm: LLMClientShape) => Effect.runPromise(ContinuationProbe.continues({ llm, model }))

beforeEach(() => ContinuationProbe.forget())

describe("asking a model server whether it continues a half-written message", () => {
  test("a server that carries the word on continues, in whichever field it answers", async () => {
    expect(await probe(answering([LLMEvent.textDelta({ id: "t", text: "nce is Paris." })]).llm)).toBe(true)
    ContinuationProbe.forget()
    expect(await probe(answering([LLMEvent.reasoningDelta({ id: "r", text: "nce is" })]).llm)).toBe(true)
  })

  test("a server that starts the reply over does not", async () => {
    const restarted = answering([
      LLMEvent.reasoningDelta({ id: "r", text: "My previous output seems cut off." }),
      LLMEvent.textDelta({ id: "t", text: "The capital of France is Paris." }),
    ])
    expect(await probe(restarted.llm)).toBe(false)
    const sent = restarted.asked[0]!
    expect(sent.messages.at(-1)?.role).toBe("assistant")
    expect((sent.http?.body as { continue_final_message?: boolean }).continue_final_message).toBe(true)
  })

  test("the answer is remembered per server, and a failed probe is asked again", async () => {
    const first = answering([LLMEvent.textDelta({ id: "t", text: "nce is Paris." })])
    await probe(first.llm)
    await probe(first.llm)
    expect(first.asked).toHaveLength(1)
    ContinuationProbe.forget()
    const down = answering("fail")
    expect(await probe(down.llm)).toBe(false)
    expect(await probe(down.llm)).toBe(false)
    expect(down.asked).toHaveLength(2)
  })
})
