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

  test("a server whose tokenizer re-merges the cut letter still continues, and junk before the word does not", async () => {
    expect(await probe(answering([LLMEvent.textDelta({ id: "t", text: "ance is Paris." })]).llm)).toBe(true)
    ContinuationProbe.forget()
    expect(await probe(answering([LLMEvent.textDelta({ id: "t", text: " ance is Paris." })]).llm), "GLM answers with a space first").toBe(true)
    ContinuationProbe.forget()
    expect(await probe(answering([LLMEvent.textDelta({ id: "t", text: " full nce is Paris." })]).llm)).toBe(false)
    ContinuationProbe.forget()
    expect(await probe(answering([LLMEvent.textDelta({ id: "t", text: "# 输出结果\n\nThe capital of France" })]).llm)).toBe(false)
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

  test("one stray answer is not taken as the server's nature: it asks again before deciding it does not continue", async () => {
    let served = 0
    const answers = ["# Final Answer\n\nThe capital of France is Paris.", "nce is Paris."]
    const asked: LLMRequest[] = []
    const flaky = {
      stream: (sent: LLMRequest) => {
        asked.push(sent)
        return Stream.fromIterable([LLMEvent.textDelta({ id: "t", text: answers[Math.min(served++, answers.length - 1)]! })])
      },
    } as unknown as LLMClientShape
    expect(await probe(flaky)).toBe(true)
    expect(asked).toHaveLength(2)
    ContinuationProbe.forget()
    const never = answering([LLMEvent.textDelta({ id: "t", text: "# 输出结果" })])
    expect(await probe(never.llm)).toBe(false)
    expect(never.asked).toHaveLength(ContinuationProbe.SAMPLES)
    expect(await probe(never.llm)).toBe(false)
    expect(never.asked, "a server that never continued is remembered").toHaveLength(ContinuationProbe.SAMPLES)
    expect(never.asked[0]!.generation?.maxTokens, "a thinking model needs room to answer at all").toBeGreaterThanOrEqual(32)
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
