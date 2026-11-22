import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { ReasoningBudget } from "@novaclaw/core/session/runner/reasoning-budget"

const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
const base = LLM.request({ model, messages: [Message.user("solve it")] })

const thought = (text: string) => LLMEvent.reasoningDelta({ id: "provider-reasoning", text })
const said = (text: string) => LLMEvent.textDelta({ id: "provider-text", text })
const finish = LLMEvent.stepFinish({ index: 0, reason: "stop" })

const prefillOf = (request: LLMRequest) => {
  const last = request.messages[request.messages.length - 1]
  if (last?.role !== "assistant") return undefined
  const part = last.content?.[0]
  return part && "text" in part ? (part.text as string) : ""
}

const run = (
  segments: LLMEvent[][],
  temperatures: (number | undefined)[],
  options: { budget?: number; start?: number } = {},
) => {
  const requests: LLMRequest[] = []
  const heard: ReasoningBudget.Heard[] = []
  const events: LLMEvent[] = []
  let call = 0
  let read = 0
  Effect.runSync(
    Stream.runForEach(
      ReasoningBudget.stream({
        request: base,
        stream: (request) => {
          requests.push(request)
          return Stream.fromIterable(segments[call++] ?? [])
        },
        budget: options.budget ?? Number.POSITIVE_INFINITY,
        pace: {
          temperature: options.start,
          read: (sentences) =>
            Effect.sync(() => {
              heard.push(sentences)
              return temperatures[read++]
            }),
        },
      }),
      (event) => Effect.sync(() => void events.push(event)),
    ),
  )
  const reasoning = events.filter(LLMEvent.is.reasoningDelta).map((event) => event.text).join("")
  const answer = events.filter(LLMEvent.is.textDelta).map((event) => event.text).join("")
  return { requests, heard, events, reasoning, answer }
}

describe("a sentence's emotion sets the temperature of what is written next", () => {
  test("🔴 thinking pauses at a sentence end, is read, and resumes from the same words at the new temperature", () => {
    const { requests, heard, reasoning, answer } = run(
      [
        [thought("This keeps failing. "), thought("lost")],
        [said("Why is it failing? I see it now.</think>The fix is one line."), finish],
      ],
      [1.03, 0.6],
      { start: 0.7 },
    )
    expect(heard[0]).toEqual({ channel: "thinking", sentences: ["This keeps failing."] })
    expect(requests).toHaveLength(3)
    expect(prefillOf(requests[2]!)).toBe("<think>\nThis keeps failing. Why is it failing? I see it now.\n</think>\n\nThe fix is one line.")
    expect(requests[2]!.generation?.temperature).toBe(0.6)
    expect(requests[0]!.generation?.temperature).toBe(0.7)
    expect(prefillOf(requests[0]!)).toBeUndefined()
    expect(prefillOf(requests[1]!)).toBe("<think>\nThis keeps failing. ")
    expect(requests[1]!.generation?.temperature).toBe(1.03)
    expect(requests[1]!.http?.body).toMatchObject({ continue_final_message: true, add_generation_prompt: false })
    expect(reasoning).toBe("This keeps failing. Why is it failing? I see it now.")
    expect(answer).toBe("The fix is one line.")
  })

  test("🔴 the reply is paced too: it resumes after the closed thought and the words already said", () => {
    const { requests, heard, answer } = run(
      [
        [thought("Easy"), said("We won! "), said("lost")],
        [said("Now let us celebrate."), finish],
      ],
      [0.99],
    )
    expect(heard[0]).toEqual({ channel: "thinking", sentences: ["Easy"] })
    expect(heard.slice(1)).toEqual([
      { channel: "speaking", sentences: ["We won!"] },
      { channel: "speaking", sentences: ["Now let us celebrate."] },
    ])
    expect(prefillOf(requests[1]!)).toBe("<think>\nEasy\n</think>\n\nWe won! ")
    expect(requests[1]!.generation?.temperature).toBe(0.99)
    expect(answer).toBe("We won! Now let us celebrate.")
  })

  test("🔴 a sentence still being written when the stream pauses is not read in two halves", () => {
    const { heard, answer } = run(
      [
        [said("It broke. Recovery is"), said("lost")],
        [said(" simple."), finish],
      ],
      [0.4, 0.5],
    )
    expect(heard.map((batch) => batch.sentences)).toEqual([["It broke."], ["Recovery is simple."]])
    expect(answer).toBe("It broke. Recovery is simple.")
  })

  test("what is left when the turn ends is still read, so the next step starts from it", () => {
    const { heard, requests } = run([[said("All done"), finish]], [0.5])
    expect(requests).toHaveLength(1)
    expect(heard).toEqual([{ channel: "speaking", sentences: ["All done"] }])
  })

  test("a state that stays the same is asked about less and less often", () => {
    const sentences = Array.from({ length: 12 }, (_, index) => `Step ${index + 1} is fine. `)
    const { heard } = run(
      [
        [thought(sentences[0]!), thought("x")],
        [said(sentences[1]! + sentences[2]!), said("x")],
        [said(sentences.slice(3, 7).join("")), said("x")],
        [said(sentences.slice(7, 12).join("") + "</think>ok"), finish],
      ],
      [0.7, 0.7, 0.7, 0.7],
      { start: 0.7 },
    )
    expect(heard.map((batch) => batch.sentences.length).slice(0, 3)).toEqual([1, 2, 4])
  })

  test("nothing is cut once a tool call has begun, and a reading that fails keeps the temperature", () => {
    const call = LLMEvent.toolCall({ id: "call-1", name: "shell", input: {} })
    const { requests, events } = run([[said("Running it. "), call, said("More text. "), finish]], [undefined])
    expect(requests).toHaveLength(2)
    expect(events.some(LLMEvent.is.toolCall)).toBe(false)
    const kept = run([[call, said("Done. "), said("More."), finish]], [0.9])
    expect(kept.requests).toHaveLength(1)
    expect(kept.events.some(LLMEvent.is.toolCall)).toBe(true)
  })

  test("the thinking budget still counts across resumed thinking", () => {
    const { requests, reasoning } = run(
      [
        [thought("One. "), thought("x")],
        [said("y".repeat(4000))],
        [said("answer"), finish],
      ],
      [0.8, 0.8, 0.8],
      { budget: 300, start: 0.7 },
    )
    expect(reasoning.length).toBeLessThan(1500)
    expect(requests.at(-1)!.generation?.temperature).toBe(0.8)
  })
})
