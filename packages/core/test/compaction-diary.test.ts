import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { ConfigCompaction } from "@novaclaw/core/config/compaction"
import { SessionEvent } from "@novaclaw/core/session/event"
import { Visceral } from "@novaclaw/core/visceral"
import { Diary } from "@novaclaw/core/diary"
import type { EventV2 } from "@novaclaw/core/event"
import type { SessionMessage } from "@novaclaw/core/session/message"
import type { SessionSchema } from "@novaclaw/core/session/schema"

const CAPS = Diary.DEFAULT_CAPS

describe("compaction writes in today's diary page", () => {
  test("the ask names the count, the room left on today's page and the exact way to write a line", () => {
    const ask = Visceral.compactionAsk(3, CAPS, 200, "Nancy")
    expect(ask).toContain("write in today's diary page the 3 things")
    expect(ask).toContain("Today's page has 200 of its 2000 characters left")
    expect(ask).toContain("~remember `Nancy's flight lands on Friday at 18:20; asked for a lift`~")
    expect(ask).not.toMatch(/\btags?\b|engram/)
  })

  test("lines are taken out of the summary, at most the count, never the example, a repeat or an empty one", () => {
    const written = [
      "## Goal",
      "- finish the robot hand",
      "",
      "~remember the hand uses five servos from the blue box~",
      "~remember Nancy prefers tea over coffee~",
      "~remember `Nancy's flight lands on Friday at 18:20; asked for a lift`~",
      "~remember !!!~",
      "~remember the hand uses five servos from the blue box~",
      "~remember the gate code is 4417~",
      "~remember one too many~",
    ].join("\n")
    const found = Visceral.diaryLinesIn(written, 3)
    expect(found.lines).toEqual(["the hand uses five servos from the blue box", "Nancy prefers tea over coffee", "the gate code is 4417"])
    expect(found.rest).toBe("## Goal\n- finish the robot hand")
  })

  test("results and tool markup the model wrote around its lines never reach the summary", () => {
    const written = [
      "<tool_result> ~result `written in today's page, 2026-11-22: 41 of 512 characters used`~",
      "",
      "## Goal",
      "- build the greenhouse",
      "",
      "~remember Nancy is allergic to penicillin~ ~result `written in today's page`~",
      "</tool_result>",
    ].join("\n")
    const found = Visceral.diaryLinesIn(written, 3)
    expect(found.lines).toEqual(["Nancy is allergic to penicillin"])
    expect(found.rest).toBe("## Goal\n- build the greenhouse")
  })

  test("the setting is clamped and defaults to three", () => {
    expect(Visceral.compactionLinesOf({})).toBe(3)
    expect(Visceral.compactionLinesOf({ compactionDiaryLines: 0 })).toBe(0)
    expect(Visceral.compactionLinesOf({ compactionDiaryLines: 99 })).toBe(Visceral.COMPACTION_LINES_RANGE[1])
  })

  const model = Model.make({
    id: "diary-test",
    provider: "test",
    route: OpenAIChat.route.with({ limits: { context: 100_000, output: 256 } }),
  })
  const user = (text: string) => ({ type: "user", text }) as unknown as SessionMessage.Message
  const assistant = (text: string) =>
    ({ type: "assistant", content: [{ type: "text", text }] }) as unknown as SessionMessage.Message

  test("a summary that forgot its diary lines gets one short follow-up that asks for them alone", async () => {
    const requests: LLMRequest[] = []
    const answers = ["## Goal\n- build the hand", "~remember five servos from the blue box~\n~remember Tom helps on Saturdays~"]
    const compactor = SessionCompaction.make({
      events: { publish: () => Effect.void } as unknown as EventV2.Interface,
      llm: {
        stream: (request: LLMRequest) => {
          requests.push(request)
          const text = answers[Math.min(requests.length - 1, answers.length - 1)]!
          return Stream.fromIterable([
            LLMEvent.textDelta({ id: "s", text }),
            LLMEvent.stepFinish({ index: 0, reason: "stop", usage: { outputTokens: 20 } }),
          ])
        },
      },
      override: new ConfigCompaction.Info({ keep: new ConfigCompaction.Keep({ tokens: 8 }) }),
      prefixHash: () => Effect.succeed("0".repeat(64)),
    })
    const laid: string[] = []
    const compacted = await Effect.runPromise(
      compactor.compactAfterOverflow(
        {
          sessionID: "ses_followup" as unknown as SessionSchema.ID,
          entries: [user(`build the hand ${"detail ".repeat(80)}`), assistant(`working ${"fact ".repeat(80)}`)].map(
            (message, index) => ({ seq: index + 1, message }),
          ),
          model,
          request: LLM.request({ model, messages: [], tools: [] }),
          diary: {
            ask: Visceral.compactionAsk(3, CAPS, 512, "Nancy"),
            lay: (summary, followUp) =>
              Effect.gen(function* () {
                const found = Visceral.diaryLinesIn(summary, 3)
                const asked = found.lines.length > 0 ? undefined : yield* followUp(Visceral.diaryFollowUp(found.rest, 3, CAPS, 512, "Nancy"))
                laid.push(...(asked === undefined ? found.lines : Visceral.diaryLinesIn(asked, 3).lines))
                return found.rest
              }),
          },
        },
        "manual",
      ),
    )
    expect(compacted).toBe(true)
    expect(requests).toHaveLength(2)
    const second = requests[1]!.messages.flatMap((message) => message.content.map((part) => ("text" in part ? part.text : ""))).join("\n")
    expect(second).toStartWith("## Goal\n- build the hand")
    expect(second).toContain("write nothing else")
    expect(laid).toEqual(["five servos from the blue box", "Tom helps on Saturdays"])
  })

  test("the fold asks for diary lines, hands the summary over, and commits only what is left", async () => {
    const requests: LLMRequest[] = []
    const published: { type: string; data: Record<string, unknown> }[] = []
    const laidFrom: string[] = []
    const compactor = SessionCompaction.make({
      events: {
        publish: (definition: { type: string }, data: Record<string, unknown>) =>
          Effect.sync(() => void published.push({ type: definition.type, data })),
      } as unknown as EventV2.Interface,
      llm: {
        stream: (request: LLMRequest) => {
          requests.push(request)
          return Stream.fromIterable([
            LLMEvent.textDelta({ id: "s", text: "## Goal\n- build the hand\n\n~remember five servos~" }),
            LLMEvent.stepFinish({ index: 0, reason: "stop", usage: { outputTokens: 20 } }),
          ])
        },
      },
      override: new ConfigCompaction.Info({ keep: new ConfigCompaction.Keep({ tokens: 8 }) }),
      prefixHash: () => Effect.succeed("0".repeat(64)),
    })
    const ask = Visceral.compactionAsk(3, CAPS, 512, "Nancy")
    const compacted = await Effect.runPromise(
      compactor.compactAfterOverflow(
        {
          sessionID: "ses_diary" as unknown as SessionSchema.ID,
          entries: [user(`build the hand ${"detail ".repeat(80)}`), assistant(`working ${"fact ".repeat(80)}`)].map(
            (message, index) => ({ seq: index + 1, message }),
          ),
          model,
          request: LLM.request({ model, messages: [], tools: [] }),
          diary: {
            ask,
            lay: (summary: string) =>
              Effect.sync(() => {
                laidFrom.push(summary)
                return Visceral.diaryLinesIn(summary, 3).rest
              }),
          },
        },
        "manual",
      ),
    )
    expect(compacted).toBe(true)
    const prompt = requests[0]!.messages.flatMap((message) => message.content.map((part) => ("text" in part ? part.text : ""))).join("\n")
    expect(prompt).toContain(SessionCompaction.SUMMARY_OPERATION)
    expect(prompt).toContain(ask)
    expect(laidFrom).toHaveLength(1)
    expect(laidFrom[0]).toContain("~remember five servos~")
    const ended = published.find((event) => event.type === SessionEvent.Compaction.Ended.type)!.data as { text: string }
    expect(ended.text).toContain("## Goal")
    expect(ended.text).not.toContain("~remember")
  })
})
