import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { Visceral } from "@novaclaw/core/visceral"
import { VisceralTools } from "@novaclaw/core/visceral/tools"
import { ReasoningBudget } from "@novaclaw/core/session/runner/reasoning-budget"

const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
const base = LLM.request({ model, messages: [Message.user("fix it")] })
const read = {
  name: "read",
  description: "Read a file.",
  inputSchema: { type: "object", properties: { filePath: { type: "string" } }, required: ["filePath"] },
}
const tools = VisceralTools.definitions([read], [])

const viscera = (mustAct: boolean): ReasoningBudget.Viscera => ({
  arity: Visceral.arityOf(tools),
  run: () => Effect.succeed(""),
  sensed: () => false,
  feel: Effect.succeed([]),
  continues: false,
  acknowledged: () => false,
  awaited: () => true,
  handsOff: () => true,
  native: (call) => {
    const mapped = VisceralTools.native(tools, call)
    return mapped === undefined || "problem" in mapped ? undefined : mapped
  },
  mustAct,
})

const run = (phases: LLMEvent[][], mustAct: boolean) => {
  const requests: LLMRequest[] = []
  const events: LLMEvent[] = []
  Effect.runSync(
    Stream.runForEach(
      ReasoningBudget.stream({
        request: base,
        stream: (request: LLMRequest) => {
          requests.push(request)
          return Stream.fromIterable(phases[requests.length - 1] ?? [])
        },
        budget: Number.POSITIVE_INFINITY,
        viscera: viscera(mustAct),
      }),
      (event) => Effect.sync(() => void events.push(event)),
    ),
  )
  return { requests, events }
}

const said = (text: string) => [LLMEvent.textDelta({ id: "text-0", text }), LLMEvent.stepFinish({ index: 0, reason: "stop" })]
const prefillOf = (request: LLMRequest) => {
  const last = request.messages.at(-1)
  const part = last?.role === "assistant" ? last.content?.[0] : undefined
  return part !== undefined && "text" in part ? String(part.text) : ""
}
const calls = (events: LLMEvent[]) => events.filter(LLMEvent.is.toolCall).map((event) => ({ name: event.name, input: event.input }))

describe("an agent that must act never ends a reply on a plan alone", () => {
  test("a reply that stops without a visceral goes on from an opened visceral, and the call runs", () => {
    const { requests, events } = run([said("Reading vars.py."), said("read lib/vars.py~")], true)
    expect(requests).toHaveLength(2)
    expect(prefillOf(requests[1]!).endsWith(`Reading vars.py.${ReasoningBudget.ACT_PREFILL}`)).toBe(true)
    expect(calls(events)).toEqual([{ name: "read", input: { filePath: "lib/vars.py" } }])
  })

  test("it opens one visceral per reply, never loops", () => {
    const { requests, events } = run([said("Reading vars.py."), said("hmm"), said("more")], true)
    expect(requests).toHaveLength(2)
    expect(calls(events)).toEqual([])
  })

  test("an agent whose replies may end its turn is left to end it", () => {
    const { requests } = run([said("Here is the answer.")], false)
    expect(requests).toHaveLength(1)
  })

  test("a reply that already calls is not touched", () => {
    const { requests, events } = run([said("Reading. ~read a.py~")], true)
    expect(requests).toHaveLength(1)
    expect(calls(events)).toEqual([{ name: "read", input: { filePath: "a.py" } }])
  })
})
