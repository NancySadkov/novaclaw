import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { ConfigCompaction } from "@novaclaw/core/config/compaction"
import { SessionEvent } from "@novaclaw/core/session/event"
import { Diary } from "@novaclaw/core/diary"
import type { EventV2 } from "@novaclaw/core/event"
import type { SessionMessage } from "@novaclaw/core/session/message"
import type { SessionSchema } from "@novaclaw/core/session/schema"

const Extract = Diary.Extract
const KEYWORDS: Diary.Extract.Keywords = { min: 2, max: 5 }
const NOW = new Date(2026, 11, 13, 9, 30, 0).getTime()

const memoryStore = (): Diary.Store => {
  const pages = new Map<string, Diary.Page>()
  const key = (agent: string, day: string) => `${agent}/${day}`
  return {
    page: (agent, day) => Effect.succeed(pages.get(key(agent, day))),
    lay: (agent, written, at) =>
      Effect.sync(() => {
        const day = Diary.dayAt(at)
        const held = pages.get(key(agent, day))
        const said = written.replace(/\s+/g, " ").trim()
        if (held !== undefined && Diary.linesIn(held.text).some((kept) => Diary.sameFact(kept, said)))
          return { kind: "repeat", day, text: held.text } as const
        const next = held === undefined ? Diary.entryOf(at, said) : `${held.text} ${Diary.entryOf(at, said)}`
        pages.set(key(agent, day), { day, text: next, created: held?.created ?? at, updated: at })
        return { kind: "laid", day, text: next } as const
      }),
    correct: () => Effect.die("unused"),
    search: () => Effect.succeed([]),
    list: (agent) => Effect.succeed([...pages.entries()].filter(([name]) => name.startsWith(`${agent}/`)).map(([, page]) => page)),
    earlier: () => Effect.succeed([]),
    count: () => Effect.succeed(pages.size),
    replace: () => Effect.die("unused"),
    clear: () => Effect.succeed(0),
  }
}

describe("the EXTRACT prompt", () => {
  const ask = Extract.ask({ chars: 1500, keywords: KEYWORDS, now: NOW, operator: "Nancy" })

  test("names every kind, with at least one made-up example of each", () => {
    for (const kind of Extract.KINDS) {
      expect(ask).toContain(`${kind}: `)
      expect(ask.split("\n").filter((line) => line.startsWith(`${kind}: `) && line.includes("| keywords: ")).length).toBeGreaterThanOrEqual(2)
    }
  })

  test("asks for repeated failures, the budget, the keyword range and today's date, in the operator's name", () => {
    expect(ask).toContain("failed at the same thing more than once")
    expect(ask).toContain("at most 1500 characters")
    expect(ask).toContain("2 to 5 keywords")
    expect(ask).toContain("Today is 2026-12-13")
    expect(ask).toContain("Nancy is allergic to penicillin")
    expect(ask).not.toContain("#<OPERATOR_NAME>")
    expect(ask).not.toMatch(/~remember/)
  })

  test("shows what today's page already holds, so it is not written twice", () => {
    const withPage = Extract.ask({ chars: 1500, keywords: KEYWORDS, now: NOW, operator: "Nancy", todayPage: "08:00:00 - Fact: Tom helps on Saturdays [Tom]." })
    expect(withPage).toContain("do not write them again: 08:00:00 - Fact: Tom helps on Saturdays [Tom].")
  })

  test("the keyword rule follows the settings, including none and exact", () => {
    const bare = Extract.ask({ chars: 500, keywords: { min: 0, max: 0 }, now: NOW, operator: "N" })
    expect(bare).toContain("Write no keywords.")
    expect(bare).not.toContain("keywords:")
    expect(bare).not.toContain("Keywords are")
    expect(Extract.ask({ chars: 500, keywords: { min: 3, max: 3 }, now: NOW, operator: "N" })).toContain("exactly 3 keywords")
  })

  test("the keyword settings default to 2..5, clamp to 0..12 and keep min under max", () => {
    expect(Extract.keywordsOf({})).toEqual({ min: 2, max: 5 })
    expect(Extract.keywordsOf({ diaryKeywordsMin: -4, diaryKeywordsMax: 99 })).toEqual({ min: 0, max: 12 })
    expect(Extract.keywordsOf({ diaryKeywordsMin: 7, diaryKeywordsMax: 3 })).toEqual({ min: 3, max: 7 })
  })
})

describe("reading what the model extracted", () => {
  test("lines of every kind are read with their keywords, whatever list marks or bold the model added", () => {
    const written = [
      "<think>let me see what matters</think>",
      "- Fact: The robot hand uses five servos from the blue box | keywords: robot hand, servos, blue box",
      "**Lesson:** The flash tool failed three times because the board needs BOOT held | keywords: flashing, ESP32, BOOT, failure",
      "2. Reminder: Order more PLA before 2026-12-20 [keywords: PLA, filament, order]",
      "Event: Tom fixed the greenhouse door (tags: Tom, greenhouse, door)",
      "Skill: Servo jitter goes away with a separate 5V supply | keywords: servo, jitter, power, 5V, supply, electronics",
      "Thought: this is not a kind",
      "Fact: The robot hand uses 5 servos from the blue box",
      "NONE",
    ].join("\n")
    expect(Extract.parse(written, KEYWORDS)).toEqual([
      { kind: "Fact", text: "The robot hand uses five servos from the blue box", keywords: ["robot hand", "servos", "blue box"] },
      { kind: "Lesson", text: "The flash tool failed three times because the board needs BOOT held", keywords: ["flashing", "ESP32", "BOOT", "failure"] },
      { kind: "Reminder", text: "Order more PLA before 2026-12-20", keywords: ["PLA", "filament", "order"] },
      { kind: "Event", text: "Tom fixed the greenhouse door", keywords: ["Tom", "greenhouse", "door"] },
      { kind: "Skill", text: "Servo jitter goes away with a separate 5V supply", keywords: ["servo", "jitter", "power", "5V", "supply"] },
      { kind: "Fact", text: "The robot hand uses 5 servos from the blue box", keywords: [] },
    ])
  })

  test("an example copied from the prompt is never kept, whoever the operator is", () => {
    const written = [
      "Fact: Nancy Drew is allergic to penicillin | keywords: Nancy, allergy",
      "Reminder: Renew the shop's TLS certificate before 2026-04-05 | keywords: TLS",
      "Fact: Mia likes green tea | keywords: Mia, tea",
    ].join("\n")
    expect(Extract.parse(written, KEYWORDS).map((memory) => memory.text)).toEqual(["Mia likes green tea"])
  })

  test("NONE and prose read as nothing", () => {
    expect(Extract.parse("NONE", KEYWORDS)).toEqual([])
    expect(Extract.parse("Nothing here is worth keeping.", KEYWORDS)).toEqual([])
  })

  test("the budget keeps the most important lines that fit, and skips what today's page already says", () => {
    const memories = Extract.parse(
      ["Fact: Tom helps on Saturdays | keywords: Tom", "Fact: Gate code is 4417 | keywords: gate", `Event: ${"long ".repeat(60)}| keywords: x, y`].join("\n"),
      KEYWORDS,
    )
    const kept = Extract.within(memories, 120, "07:00:00 - Fact: Tom helps on Saturdays [Tom].")
    expect(kept.map((memory) => memory.text)).toEqual(["Gate code is 4417"])
  })

  test("laid lines land on today's page with the time, the kind and the keywords, one second apart", async () => {
    const store = memoryStore()
    const written = await Effect.runPromise(
      Extract.layInto({
        store,
        agent: "agt_a",
        extracted: "Fact: Gate code is 4417 | keywords: gate, code\nSkill: Reset the router by holding WPS ten seconds | keywords: router, WPS",
        chars: 2000,
        keywords: KEYWORDS,
        at: NOW,
      }),
    )
    expect(written).toEqual({ laid: 2, repeats: 0 })
    const page = await Effect.runPromise(store.page("agt_a", "2026-12-13"))
    expect(page?.text).toBe(
      "09:30:00 - Fact: Gate code is 4417 [gate, code]. 09:30:01 - Skill: Reset the router by holding WPS ten seconds [router, WPS].",
    )
    const again = await Effect.runPromise(
      Extract.layInto({ store, agent: "agt_a", extracted: "Fact: Gate code is 4417 | keywords: gate", chars: 2000, keywords: KEYWORDS, at: NOW + 60_000 }),
    )
    expect(again).toEqual({ laid: 0, repeats: 0 })
  })
})

describe("compaction extracts into the diary before it summarizes", () => {
  const model = Model.make({
    id: "diary-test",
    provider: "test",
    route: OpenAIChat.route.with({ limits: { context: 100_000, output: 256 } }),
  })
  const user = (text: string) => ({ type: "user", text }) as unknown as SessionMessage.Message
  const assistant = (text: string) =>
    ({ type: "assistant", content: [{ type: "text", text }] }) as unknown as SessionMessage.Message
  const textOf = (request: LLMRequest) =>
    request.messages.flatMap((message) => message.content.map((part) => ("text" in part ? part.text : ""))).join("\n")
  const entries = [user(`build the hand ${"detail ".repeat(80)}`), assistant(`working ${"fact ".repeat(80)}`)].map(
    (message, index) => ({ seq: index + 1, message }),
  )
  const live = [Message.user("build the robot hand, Nancy says it needs five servos"), Message.assistant("On it.")]

  const run = async (answer: (request: LLMRequest, index: number) => Stream.Stream<LLMEvent, never>) => {
    const requests: LLMRequest[] = []
    const published: { type: string; data: Record<string, unknown> }[] = []
    const laid: string[] = []
    const compactor = SessionCompaction.make({
      events: {
        publish: (definition: { type: string }, data: Record<string, unknown>) =>
          Effect.sync(() => void published.push({ type: definition.type, data })),
      } as unknown as EventV2.Interface,
      llm: {
        stream: (request: LLMRequest) => {
          requests.push(request)
          return answer(request, requests.length - 1)
        },
      },
      override: new ConfigCompaction.Info({ keep: new ConfigCompaction.Keep({ tokens: 8 }) }),
      prefixHash: () => Effect.succeed("0".repeat(64)),
    })
    const ask = Extract.ask({ chars: 600, keywords: KEYWORDS, now: NOW, operator: "Nancy" })
    const compacted = await Effect.runPromise(
      compactor.compactAfterOverflow(
        {
          sessionID: "ses_extract" as unknown as SessionSchema.ID,
          entries,
          model,
          request: LLM.request({ model, messages: live, tools: [] }),
          diary: { ask, outputTokens: Extract.outputTokensOf(600), lay: (text) => Effect.sync(() => void laid.push(text)) },
        },
        "manual",
      ),
    )
    return { compacted, requests, published, laid, ask }
  }

  const said = (text: string) =>
    Stream.fromIterable([
      LLMEvent.textDelta({ id: "s", text }),
      LLMEvent.stepFinish({ index: 0, reason: "stop", usage: { outputTokens: 20 } }),
    ])

  test("the first request is the context being compacted plus EXTRACT, and the summary never sees it", async () => {
    const { compacted, requests, published, laid, ask } = await run((_request, index) =>
      said(index === 0 ? "Fact: The hand needs five servos | keywords: robot hand, servos" : "## Goal\n- build the hand"),
    )
    expect(compacted).toBe(true)
    expect(requests).toHaveLength(2)
    const extract = requests[0]!
    expect(textOf(extract)).toStartWith("build the robot hand")
    expect(textOf(extract)).toContain(ask)
    expect(textOf(extract)).not.toContain(SessionCompaction.SUMMARY_OPERATION)
    expect(extract.generation?.maxTokens).toBe(Math.min(Extract.outputTokensOf(600), 256))
    expect(textOf(requests[1]!)).toContain(SessionCompaction.SUMMARY_OPERATION)
    expect(textOf(requests[1]!)).not.toContain("EXTRACT")
    expect(laid).toEqual(["Fact: The hand needs five servos | keywords: robot hand, servos"])
    const deltas = published.filter((event) => event.type === SessionEvent.Compaction.Delta.type).map((event) => event.data["text"])
    expect(deltas).toEqual(["## Goal\n- build the hand"])
    const ended = published.find((event) => event.type === SessionEvent.Compaction.Ended.type)!.data as { text: string }
    expect(ended.text).toBe("## Goal\n- build the hand")
  })

  test("an extract that fails or answers nothing never stops the compaction", async () => {
    const failing = await run((_request, index) =>
      index === 0 ? Stream.fromIterable([LLMEvent.providerError({ message: "boom" })]) : said("## Goal\n- keep going"),
    )
    expect(failing.compacted).toBe(true)
    expect(failing.laid).toEqual([])
    const ended = failing.published.find((event) => event.type === SessionEvent.Compaction.Ended.type)!.data as { text: string }
    expect(ended.text).toBe("## Goal\n- keep going")
  })
})
