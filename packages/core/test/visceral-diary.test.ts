import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { ReasoningBudget } from "@novaclaw/core/session/runner/reasoning-budget"
import { Visceral } from "@novaclaw/core/visceral"
import { VisceralScan } from "@novaclaw/core/visceral/scan"
import { Diary } from "@novaclaw/core/diary"
import { Database } from "@novaclaw/core/database/database"
import { AgentDiaryEarlierTable } from "@novaclaw/core/diary/diary.sql"
import { testEffect } from "./lib/effect"
import { canonical } from "./lib/outcome"

const it = testEffect(Database.layerFromPath(":memory:"))
const NOW = new Date(2026, 10, 22, 9, 30).getTime()
const HOUR = 3_600_000
const DAY_MS = 24 * HOUR
const CAPS = Diary.DEFAULT_CAPS
const DIARY = Visceral.enabled({ ...Visceral.NONE, calc: true, diary: true })
const ARITY = Visceral.arityOf(DIARY)

const memoryStore = (): Diary.Store => {
  const pages = new Map<string, { text: string; created: number; updated: number }>()
  const key = (agent: string, day: string) => `${agent}|${day}`
  const list = (agent: string, range: Diary.Range = {}) =>
    [...pages]
      .filter(([held]) => held.startsWith(`${agent}|`))
      .map(([held, page]) => ({ day: held.split("|")[1]!, text: page.text, created: page.created, updated: page.updated }))
      .filter((page) => (range.from === undefined || page.day >= range.from) && (range.to === undefined || page.day <= range.to))
      .sort((first, second) => first.day.localeCompare(second.day))
  return {
    page: (agent, day) => Effect.sync(() => list(agent).find((page) => page.day === day)),
    lay: (agent, written, at) =>
      Effect.sync((): Diary.Laid => {
        const day = Diary.dayAt(at)
        const held = pages.get(key(agent, day))
        if (held !== undefined && Diary.linesIn(held.text).some((kept) => Diary.sameFact(kept, written)))
          return { kind: "repeat", day, text: held.text }
        const line = Diary.entryOf(at, written)
        const next = held === undefined ? line : `${held.text} ${line}`
        pages.set(key(agent, day), { text: next, created: held?.created ?? at, updated: at })
        return { kind: "laid", day, text: next }
      }),
    correct: (agent, day, time, written, at) =>
      Effect.sync((): Diary.Corrected => {
        const held = pages.get(key(agent, day))
        const outcome = Diary.corrected(held?.text ?? "", time, written, at)
        if (outcome.kind !== "corrected") return { ...outcome, day }
        pages.set(key(agent, day), { ...held!, text: outcome.text, updated: at })
        return { kind: "corrected", day, stamp: outcome.stamp, text: outcome.text }
      }),
    search: (agent, pattern, limit) => Effect.sync(() => list(agent).filter((page) => pattern.test(page.text)).slice(0, limit)),
    list: (agent, range) => Effect.sync(() => list(agent, range)),
    earlier: () => Effect.succeed([]),
    count: (agent) => Effect.sync(() => list(agent).length),
    replace: () => Effect.succeed({ imported: 0, skipped: 0 }),
    clear: () => Effect.succeed(0),
  }
}

const bookAt = (clock: () => number = () => NOW, store: Diary.Store = memoryStore(), caps: Diary.Caps = CAPS) =>
  Diary.book({ store, agent: "agt_d", caps, clock })

const hostOf = (diary: Diary.Book | undefined): Visceral.Host => ({
  showEmotion: () => Effect.void,
  react: () => Effect.succeed("reacted"),
  touch: () => Effect.void,
  act: () => Effect.void,
  evaluate: () => Effect.succeed({ value: "" }),
  ...(diary === undefined ? { now: () => NOW } : { diary }),
})

const seed = (store: Diary.Store, text: string, at: number = NOW, agent = "agt_d") => Effect.runSync(store.lay(agent, text, at))

const answer = (host: Visceral.Host, written: string) => {
  const [call] = VisceralScan.calls(written, ARITY)
  if (call === undefined) throw new Error(`not a visceral: ${written}`)
  return Effect.runSync(Visceral.run(DIARY, call, host))
}

describe("the diary viscerals are written like any other", () => {
  test("remember is retired: written or called as a tool, it is not a visceral", () => {
    expect(VisceralScan.calls("Noted. ~remember Sam is allergic to penicillin~ Then", ARITY, { strangers: true })).toMatchObject([
      { name: "remember", problem: "Nothing ran: there is no ~~remember~~" },
    ])
    expect(Visceral.asToolCall(DIARY, "remember", { text: "gate code 4417" }, "Nancy")).toBeUndefined()
    expect(DIARY.map((definition) => definition.name)).not.toContain("remember")
  })

  test("a date on its own is the day visceral, and writes back the same way", () => {
    const written = VisceralScan.write(Visceral.DAY, ["2026-03-14"])
    expect(written).toBe("~2026-03-14~")
    const [call] = VisceralScan.calls(`Let me look. ${written} and then`, ARITY)
    expect(call).toMatchObject({ name: Visceral.DAY, args: ["2026-03-14"] })
    expect(VisceralScan.calls("~day 2026-3-4~", ARITY)[0]?.args).toEqual(["2026-3-4"])
  })

  test("prose that merely starts with a number between marks is not a date", () => {
    expect(VisceralScan.calls("it took ~5 minutes~ to load", ARITY)).toEqual([])
    expect(VisceralScan.calls("about ~5~ of them", ARITY)).toEqual([])
    expect(VisceralScan.calls("from ~2026 to 2027~", ARITY)).toEqual([])
  })

  test("a visceral the model runs straight into its next sentence, with no space, still ends at its mark", () => {
    const [call] = VisceralScan.calls("~recall car|vehicle|fob|keys~If you have a spare key", ARITY)
    expect(call).toMatchObject({ name: Visceral.RECALL, args: ["car|vehicle|fob|keys"] })
    expect(VisceralScan.visibleText("~recall car|fob~If you have", ARITY)).toBe("If you have")
    expect(VisceralScan.calls("~recall ate a~b~ then", ARITY)[0]?.args, "a lower-case letter still continues the argument").toEqual([
      "ate a~b",
    ])
  })

  test("recent, yesterday, date and time take nothing; recall takes a pattern", () => {
    const calls = VisceralScan.calls("~recent~ ~yesterday~ ~date~ ~time~ ~recall penicillin|antibiotic~", ARITY)
    expect(calls.map((call) => [call.name, ...call.args])).toEqual([
      [Visceral.RECENT],
      [Visceral.YESTERDAY],
      [Visceral.DATE],
      [Visceral.TIME],
      [Visceral.RECALL, "penicillin|antibiotic"],
    ])
  })
})

describe("the diary store", () => {
  it.effect("each laid line goes on that day's page, after the time of day, and a new day starts a new page", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = Diary.store(db)
      expect(yield* store.lay("agt_a", "planted tomatoes", NOW)).toEqual({
        kind: "laid",
        day: "2026-11-22",
        text: "09:30:00 - planted tomatoes.",
      })
      const second = yield* store.lay("agt_a", "Tom helped.  ", NOW + HOUR)
      expect(second.text).toBe("09:30:00 - planted tomatoes. 10:30:00 - Tom helped.")
      expect((yield* store.lay("agt_a", "Tom helped with it", NOW + 2 * HOUR)).kind, "the same fact twice").toBe("repeat")
      yield* store.lay("agt_a", "rain all day", NOW + DAY_MS)
      expect((yield* store.list("agt_a")).map((page) => page.day)).toEqual(["2026-11-22", "2026-11-23"])
      expect(yield* store.page("agt_a", "2026-11-23")).toMatchObject({ text: "09:30:00 - rain all day." })
      expect(yield* store.page("agt_b", "2026-11-22")).toBeUndefined()
      expect((yield* store.list("agt_a", { from: "2026-11-23" })).map((page) => page.day)).toEqual(["2026-11-23"])
      expect((yield* store.list("agt_a", { to: "2026-11-22" })).map((page) => page.day)).toEqual(["2026-11-22"])
      expect(yield* store.count("agt_a")).toBe(2)
    }),
  )

  it.effect("a day's page holds every extract of that day, past the extract length", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = Diary.store(db)
      for (let index = 0; index < 40; index++) yield* store.lay("agt_f", `Fact: item ${index} sits on shelf ${index * 7} ${"x".repeat(80)}`, NOW + index * 1000)
      const page = yield* store.page("agt_f", "2026-11-22")
      expect(page!.text.length).toBeGreaterThan(Diary.DEFAULT_CHARS)
      expect(Diary.linesIn(page!.text)).toHaveLength(40)
    }),
  )

  it.effect("a page rewritten in the past is still found underneath by a search", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = Diary.store(db)
      yield* store.lay("agt_e", "09:30:00 - Mom's system; cake for Olga, oven 175C", NOW)
      yield* db
        .insert(AgentDiaryEarlierTable)
        .values({ agent: "agt_e", day: "2026-11-22", text: "09:30:00 - baked a lemon cake for Grandma Olga.", kind: "rewritten", replaced: NOW })
        .run()
      const found = yield* store.search("agt_e", /lemon cake/i, 5, NOW)
      expect(found).toHaveLength(1)
      expect(found[0]!.text).toStartWith(Diary.EARLIER_SHOWN.rewritten)
      expect((yield* store.search("agt_e", /Olga/i, 5, NOW)).map((page) => page.day), "the current page wins when it matches").toEqual([
        "2026-11-22",
      ])
      yield* store.clear("agt_e")
      expect(yield* store.earlier("agt_e")).toEqual([])
    }),
  )

  it.effect("a search matches case-blind across every page and brings the days nearest in time first", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = Diary.store(db)
      for (const [days, text] of [
        [-30, "dentist: one filling"],
        [-2, "Sam's penicillin rash"],
        [-10, "bought tyres"],
        [-1, "dentist called back"],
      ] as const)
        yield* store.lay("agt_s", text, NOW + days * DAY_MS)
      expect((yield* store.search("agt_s", /DENTIST/i, 10, NOW)).map((page) => page.text.slice(11))).toEqual([
        "dentist called back.",
        "dentist: one filling.",
      ])
      expect((yield* store.search("agt_s", /^2026-10/, 10, NOW)).map((page) => page.day), "dates match too").toEqual([
        "2026-10-23",
      ])
      const words = Diary.wordsOf("daughter strep throat antibiotic rash")
      expect(
        (yield* store.search("agt_s", /daughter strep throat antibiotic rash/i, 10, NOW, words)).map((page) => page.text.slice(11)),
        "words written as a sentence still find the page that holds one of them",
      ).toEqual(["Sam's penicillin rash."])
      expect(yield* store.search("agt_s", /nothing here at all/i, 10, NOW, Diary.wordsOf("nothing here at all"))).toEqual([])
      expect((yield* store.search("agt_s", /dentist|penicillin/i, 2, NOW)).map((page) => page.day)).toEqual([
        "2026-11-21",
        "2026-11-20",
      ])
    }),
  )

  it.effect("the whole diary exports as json and imports back, skipping a page that breaks the rules", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = Diary.store(db)
      yield* store.lay("agt_c", "first", NOW)
      const file = Diary.exported(yield* store.list("agt_c"))
      expect(file).toEqual({ format: Diary.FORMAT, pages: [{ day: "2026-11-22", text: "09:30:00 - first." }] })
      const imported = yield* store.replace(
        "agt_c",
        {
          format: Diary.FORMAT,
          pages: [
            { day: "2026-10-05", text: "12:00:00 - painted the fence." },
            { day: "2026-02-30", text: "not a real day" },
            { day: "2026-10-06", text: "   " },
            { day: "2026-10-07", text: "x".repeat(CAPS.chars + 1) },
            { day: "2026-10-5", text: "the same day again" },
          ],
        },
        NOW,
      )
      expect(imported).toEqual({ imported: 2, skipped: 3 })
      expect((yield* store.list("agt_c")).map((page) => page.day), "a long page is a busy day, not a broken one").toEqual([
        "2026-10-05",
        "2026-10-07",
      ])
      expect(yield* store.clear("agt_c")).toBe(2)
      expect(yield* store.list("agt_c")).toEqual([])
    }),
  )

  test("a regular expression that does not compile is searched for as plain text, and an empty one is refused", () => {
    expect(Diary.patternOf("tyres (winter")).toBeInstanceOf(RegExp)
    expect((Diary.patternOf("tyres (winter") as RegExp).test("Bought tyres (winter) today")).toBe(true)
    expect(Diary.patternOf("  ")).toBe("write what to look for")
    expect(typeof Diary.patternOf("a".repeat(Diary.MAX_PATTERN_CHARS + 1))).toBe("string")
  })

  test("a fact told again in other words is the same fact; a changed number, a denial or a different thing is not", () => {
    expect(Diary.sameFact("budget is 900 euros, hard cap", "budget agreed at 900 euros")).toBe(true)
    expect(Diary.sameFact("budget agreed at 900 euros", "budget raised to 1200 euros")).toBe(false)
    expect(Diary.sameFact("Nancy is allergic to penicillin", "Nancy is not allergic to penicillin")).toBe(false)
    expect(Diary.sameFact("Nancy prefers tea", "Nancy prefers coffee")).toBe(false)
  })

  test("days are read whatever their zero padding, and only real calendar days", () => {
    expect(Diary.dayOf("2026-3-4")).toBe("2026-03-04")
    expect(Diary.dayOf("2026-02-29")).toBeUndefined()
    expect(Diary.dayOf("2028-02-29")).toBe("2028-02-29")
    expect(Diary.yesterdayOf(new Date(2026, 2, 1, 0, 30).getTime())).toBe("2026-02-28")
    expect(Diary.dateOf(NOW)).toBe("2026-11-22, Sunday")
  })
})

describe("what the diary viscerals answer", () => {
  test("lookups bring back what was laid; an over-long day comes back as its latest entries, with a note", () => {
    const store = memoryStore()
    for (let index = 0; index < 300; index++) seed(store, `Fact: shelf ${index} holds box ${index} ${"y".repeat(60)}`, NOW + index * 1000)
    seed(store, "Lesson: the penicillin rash came back twice [Sam, penicillin, rash]", NOW + 400_000)
    const host = hostOf(bookAt(() => NOW + DAY_MS, store))
    const day = answer(host, "~2026-11-22~")
    expect(day.length).toBeLessThan(Diary.MONTH_CHARS + 600)
    expect(day).toContain("Lesson: the penicillin rash came back twice [Sam, penicillin, rash].")
    expect(day).not.toContain("shelf 0 holds")
    expect(day).toMatch(/2026-11-22 has \d+ earlier entries not brought back: only the latest 20000 characters of a day come at once/)
    const recalled = answer(host, "~recall penicillin~")
    expect(recalled).toBe(" Recalled `2026-11-22 09:36:40 - Lesson: the penicillin rash came back twice [Sam, penicillin, rash].`")
  })

  test("a day and yesterday bring back that page, recent brings back the latest entries across days, and each says Nothing when nothing was written", () => {
    const store = memoryStore()
    let now = NOW - DAY_MS
    const host = hostOf(bookAt(() => now, store))
    seed(store, "planted tomatoes", now)
    now = NOW
    seed(store, "watered them", now)
    expect(answer(host, "~yesterday~")).toBe(" Recalled `2026-11-21 09:30:00 - planted tomatoes.`")
    expect(answer(host, "~recent~")).toBe(" Recalled `2026-11-21 09:30:00 - planted tomatoes.` `2026-11-22 09:30:00 - watered them.`")
    expect(answer(host, "~2026-11-21~")).toBe(" Recalled `2026-11-21 09:30:00 - planted tomatoes.`")
    expect(canonical(answer(host, "~2026-11-01~"))).toBe(" Nothing.")
    expect(canonical(answer(host, "~2026-02-30~"))).toBe(" Failed: 2026-02-30 is not a date like 2026-03-14.")
  })

  test("recall brings back the matching pages, and says Nothing when nothing matched", () => {
    const store = memoryStore()
    seed(store, "Sam has a penicillin rash")
    const host = hostOf(bookAt(() => NOW, store))
    expect(answer(host, "~recall PENICILLIN|antibiotic~")).toBe(" Recalled `2026-11-22 09:30:00 - Sam has a penicillin rash.`")
    expect(canonical(answer(host, "~recall dentist~"))).toBe(" Nothing.")
  })

  test("date and time read the clock, with the diary or without it", () => {
    expect(answer(hostOf(bookAt()), "~date~")).toBe(" Today is 2026-11-22, Sunday.")
    expect(answer(hostOf(bookAt()), "~time~")).toMatch(/^ It is 09:30:00 \(UTC[+-]\d{1,2}(?::\d{2})?\)\.$/)
    expect(answer(hostOf(undefined), "~date~")).toBe(" Today is 2026-11-22, Sunday.")
    expect(canonical(answer(hostOf(undefined), "~recent~"))).toBe(" Failed: the diary is off.")
  })

  test("time names the timezone it is read in, half and quarter hours included", () => {
    const before = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone
    const at = Date.UTC(2026, 11, 3, 12)
    const host = { ...hostOf(undefined), now: () => at }
    const zones = [
      ["Asia/Kolkata", " It is 17:30:00 (UTC+5:30)."],
      ["America/New_York", " It is 07:00:00 (UTC-5)."],
      ["UTC", " It is 12:00:00 (UTC+0)."],
      ["Asia/Kathmandu", " It is 17:45:00 (UTC+5:45)."],
    ] as const
    try {
      for (const [zone, said] of zones) {
        process.env.TZ = zone
        expect(answer(host, "~time~")).toBe(said)
      }
    } finally {
      process.env.TZ = before
    }
  })

})

const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
const base = LLM.request({ model, messages: [Message.user("hello")] })
const thought = (text: string) => LLMEvent.reasoningDelta({ id: "r", text })
const spoken = (text: string) => LLMEvent.textDelta({ id: "t", text })
const stop = LLMEvent.stepFinish({ index: 0, reason: "stop" })
const prefillOf = (request: LLMRequest) => {
  const last = request.messages[request.messages.length - 1]
  if (last?.role !== "assistant") return undefined
  return last.content.map((part) => (part.type === "text" ? part.text : "")).join("")
}

const drive = (phases: LLMEvent[][], options: { continues?: boolean; refused?: number[]; handsOff?: boolean } = {}) => {
  const continues = options.continues ?? true
  const host = hostOf(bookAt())
  const requests: LLMRequest[] = []
  const events: LLMEvent[] = []
  let served = 0
  Effect.runSync(
    Stream.runForEach(
      ReasoningBudget.stream({
        request: base,
        budget: Number.POSITIVE_INFINITY,
        stream: (request) => {
          requests.push(request)
          if (options.refused?.includes(requests.length - 1)) return Stream.fail(new Error("HTTP 400"))
          return Stream.fromIterable(phases[served++] ?? [stop])
        },
        viscera: {
          arity: ARITY,
          run: (found) => Visceral.run(DIARY, found, host),
          awaited: (found) => !Visceral.acknowledges(DIARY, found),
          sensed: () => false,
          feel: Effect.succeed([]),
          continues,
          acknowledged: (found) => !continues && Visceral.acknowledges(DIARY, found),
          ...(options.handsOff === true
            ? {
                handsOff: (found: VisceralScan.Call) => !Visceral.acknowledges(DIARY, found) && Visceral.handsOver(DIARY, found),
                defers: (found: VisceralScan.Call) => Visceral.defers(DIARY, found),
                handsOffThought: (found: VisceralScan.Call) => Visceral.handsOver(DIARY, found),
              }
            : {}),
        },
      }),
      (event) => Effect.sync(() => void events.push(event)),
    ),
  )
  const text = (match: (id: string) => boolean) =>
    events.flatMap((event) => (LLMEvent.is.reasoningDelta(event) && match(event.id) ? [event.text] : [])).join("")
  return {
    requests,
    prefills: requests.map(prefillOf),
    thinking: text((id) => id.startsWith("reasoning-")),
    answer: events.flatMap((event) => (LLMEvent.is.textDelta(event) ? [event.text] : [])).join(""),
    calls: events.filter((event) => LLMEvent.is.toolCall(event)),
    finish: events.findLast((event) => LLMEvent.is.stepFinish(event)),
    events,
  }
}

describe("the runner answers diary viscerals", () => {
  test("a page asked for mid-thought is answered in place and the thought carries on", () => {
    const run = drive([[thought("What happened? ~yesterday~ "), stop], [thought("Nothing then."), spoken("Quiet day."), stop]])
    expect(canonical(run.prefills[1])).toBe("<think>\nWhat happened? ~yesterday~ Nothing. ")
    expect(run.answer).toBe("Quiet day.")
  })

  test("a reply the provider will not resume with its thought is resumed alone, once, and its reasoning never leaks into the reply", () => {
    const run = drive(
      [
        [thought("Think."), spoken("Let me check. ~recent~ "), stop],
        [thought("hidden musing"), spoken("Nothing yet today."), stop],
      ],
      { refused: [1] },
    )
    expect(run.requests).toHaveLength(3)
    expect(canonical(run.prefills[2])).toBe("Let me check. ~recent~ Nothing. ")
    expect(run.answer).toBe("Let me check. Nothing yet today.")
    expect(run.thinking).toBe("Think.")
  })

  test("a page asked for anywhere is answered in place and the same reply goes on, with no extra step", () => {
    for (const phase of [
      [thought("Think."), spoken("Let me check. ~2026-11-03~"), stop],
      [thought("Look it up. ~2026-11-03~"), stop],
      [thought("Think."), spoken("Let me look. ~recall dentist~"), stop],
    ]) {
      const run = drive([phase, [spoken("Found it."), stop]], { handsOff: true })
      const said = JSON.stringify(phase.map((event) => ("text" in event ? event.text : "")))
      expect(run.calls, said).toHaveLength(0)
      expect(run.requests, said).toHaveLength(2)
      expect(run.finish, said).not.toMatchObject({ reason: "tool-calls" })
    }
  })

  test("a page asked for in a reply is answered inside it and the reply resumes after the answer", () => {
    const run = drive([[thought("Think."), spoken("Let me check. ~yesterday~ and then more"), stop], [spoken("So it rained."), stop]], {
      handsOff: true,
    })
    expect(run.calls).toHaveLength(0)
    expect(run.requests).toHaveLength(2)
    expect(canonical(run.prefills[1])).toContain("Let me check. ~yesterday~ Nothing. ")
    expect(run.answer).toEndWith("So it rained.")
  })

  test("corrections written in a reply never cut it: they are handed over together when the reply ends", () => {
    const run = drive([[thought("Fix them."), spoken("Fixing. ~correct 09:30 `Sam, not Tom`~ and ~correct 10:30 `gate code 4417`~ done."), stop]], {
      handsOff: true,
    })
    expect(run.requests).toHaveLength(1)
    expect(run.answer).toBe("Fixing. and done.")
    expect(run.calls).toMatchObject([{ input: { written: "~correct 09:30 `Sam, not Tom`~ ~correct 10:30 `gate code 4417`~" } }])
  })

  test("a page asked for after a correction is answered in place; the correction still waits for the reply's end", () => {
    const run = drive([[spoken("Ok ~correct 09:30 `Sam, not Tom`~ now ~recent~ then"), stop], [spoken("done"), stop]], { handsOff: true })
    expect(run.requests).toHaveLength(2)
    expect(run.calls).toMatchObject([{ input: { written: "~correct 09:30 `Sam, not Tom`~" } }])
  })

  test("a visceral hidden inside a tool's input is named as having done nothing there", () => {
    expect(Visceral.insideTool(DIARY, "bash", { command: 'echo "~recent~"' })).toStartWith("~recent~ did nothing here")
    expect(Visceral.insideTool(DIARY, "bash", { command: "ls -la" })).toBeUndefined()
    expect(Visceral.insideTool(DIARY, Visceral.TOOL, { written: "~recent~" })).toBeUndefined()
  })

  test("a search for a tool that a visceral already is answers with how to write the visceral", () => {
    const note = Visceral.soughtAsTool(DIARY, "tool_search", { query: "read my diary" }, "Nancy")
    expect(note).toContain("is a visceral, not a tool")
    expect(note).not.toContain("~remember")
    expect(note).toContain("~recall `flight airport`~")
    expect(Visceral.soughtAsTool(DIARY, "tool_search", { query: "what time is it" }, "Nancy")).toContain("~time~")
    expect(Visceral.soughtAsTool(DIARY, "tool_search", { query: "list saved files" }, "Nancy")).toBeUndefined()
  })

  test("the runner runs a handed-off visceral from its written form", () => {
    expect(Visceral.asToolCall(DIARY, Visceral.TOOL, { written: "~2026-11-03~" }, "Nancy")).toMatchObject({
      run: { name: Visceral.DAY, args: ["2026-11-03"] },
    })
    expect(
      Visceral.asToolCall(DIARY, Visceral.TOOL, { written: "~correct 09:30 x~ ~result `z`~ ~recent~" }, "Nancy"),
    ).toMatchObject({ run: { name: Visceral.CORRECT }, then: [{ name: Visceral.RECENT }] })
  })
})

describe("a wrong line keeps its place and gains a dated correction", () => {
  it.effect("correct adds the correction after the entry on any day, keeps the wrong entry, and stacks later corrections", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = Diary.store(db)
      yield* store.lay("agt_c", "Dad's system said exit is unavailable", NOW)
      yield* store.lay("agt_c", "made the shopping list", NOW + HOUR)
      const nextDay = NOW + DAY_MS + 2 * HOUR
      expect(yield* store.correct("agt_c", "2026-11-22", "9:30", "it was Mom's system, not Dad's", nextDay)).toEqual({
        kind: "corrected",
        day: "2026-11-22",
        stamp: "09:30:00",
        text:
          "09:30:00 - Dad's system said exit is unavailable. 2026-11-23 11:30:00 Correction: it was Mom's system, not Dad's. " +
          "10:30:00 - made the shopping list.",
      })
      yield* store.correct("agt_c", "2026-11-22", "09:30:00", "the exit opened again at noon.", nextDay + HOUR)
      expect((yield* store.page("agt_c", "2026-11-22"))?.text).toBe(
        "09:30:00 - Dad's system said exit is unavailable. 2026-11-23 11:30:00 Correction: it was Mom's system, not Dad's. " +
          "2026-11-23 12:30:00 Correction: the exit opened again at noon. 10:30:00 - made the shopping list.",
      )
      expect(yield* store.earlier("agt_c"), "nothing is replaced, so nothing is kept underneath").toEqual([])
      const found = yield* store.search("agt_c", /Mom's system/i, 5, nextDay)
      expect(found.map((page) => page.day)).toEqual(["2026-11-22"])
      expect(found[0]!.text).toContain("Dad's system said exit is unavailable")

      expect(yield* store.correct("agt_c", "2026-11-22", "11:00", "nothing", nextDay)).toEqual({
        kind: "unfound",
        day: "2026-11-22",
        stamps: ["09:30:00", "10:30:00"],
      })
      expect(yield* store.correct("agt_c", "2026-11-22", "soon", "nothing", nextDay)).toMatchObject({ kind: "unfound" })
      expect(yield* store.correct("agt_c", "2026-11-22", "09:30", "x".repeat(400), nextDay)).toMatchObject({ kind: "over" })
      expect(yield* store.correct("agt_c", "2026-11-20", "09:30", "a page never written", nextDay)).toEqual({
        kind: "unfound",
        day: "2026-11-20",
        stamps: [],
      })
    }),
  )

  test("an entry already recalled comes back once it carries a correction, with the correction", () => {
    const held = Visceral.heldIn("~recall tomatoes~ Recalled `2026-11-22 09:30:00 - Tom planted the tomatoes.`")
    const before = { day: "2026-11-22", text: "09:30:00 - Tom planted the tomatoes." }
    expect(Visceral.freshResult([before], held)).toEqual({ held: "recalled" })
    const after = { day: "2026-11-22", text: "09:30:00 - Tom planted the tomatoes. 2026-11-23 09:30:00 Correction: Sam planted them, not Tom." }
    expect(Visceral.freshResult([after], held)).toEqual({ recalled: [after] })
  })

  test("two entries in the same minute need the seconds", () => {
    const page = "15:05:10 - one thing. 15:05:40 - another thing."
    const at = new Date(2026, 10, 23, 8, 0).getTime()
    expect(Diary.corrected(page, "15:05", "x", at)).toEqual({ kind: "ambiguous", stamp: "15:05:10" })
    expect(Diary.corrected(page, "15:05:40", "the other thing", at)).toMatchObject({
      kind: "corrected",
      text: "15:05:10 - one thing. 15:05:40 - another thing. 2026-11-23 08:00:00 Correction: the other thing.",
    })
  })

  test("the correct visceral takes the entry's day and time, in either written form, and today when the day is left out", () => {
    const later = NOW + DAY_MS
    const store = memoryStore()
    const host = hostOf(bookAt(() => NOW, store))
    seed(store, "Tom planted the tomatoes")
    const nextDay = hostOf(bookAt(() => later, store))
    expect(canonical(answer(nextDay, "~correct 2026-11-22 09:30 `Sam planted them, not Tom`~"))).toBe(" Success.")
    expect(canonical(answer(nextDay, "~correct `2026-11-22 09:30:00` `and he watered them`~"))).toBe(" Success.")
    expect(canonical(answer(nextDay, "~correct 2026-11-22 10:00 Sam planted the tomatoes~"))).toBe(
      " Failed: 2026-11-22 has no entry at that time; its entries are at 09:30:00.",
    )
    expect(canonical(answer(nextDay, "~correct 09:30 Sam planted the tomatoes~"))).toBe(
      " Failed: 2026-11-23 has no diary entries to correct.",
    )
    expect(canonical(answer(nextDay, "~correct 2026-13-40 09:30 Sam~"))).toBe(" Failed: write the entry's day like 2026-03-14.")
    expect(canonical(answer(host, "~2026-11-22~"))).toContain(
      "09:30:00 - Tom planted the tomatoes. 2026-11-23 09:30:00 Correction: Sam planted them, not Tom. 2026-11-23 09:30:00 Correction: and he watered them.",
    )
    const section = Visceral.promptSection(DIARY, "Nancy")!
    expect(section).toContain("~correct <day of the entry> <time of the entry> <what is true>~ adds a dated Correction: line right after that entry")
    expect(section).toContain("The wrong entry stays, so you remember it was wrong")
  })
})

describe("the prompt teaches the diary", () => {
  test("every diary visceral is listed with an example, and the diary line says how pages work", () => {
    const section = Visceral.promptSection(DIARY, "Nancy")!
    expect(section).not.toContain("~remember")
    expect(section).toContain("It writes itself: before each compaction you are asked to EXTRACT")
    expect(section).toContain(
      "~<yyyy-mm-dd>~ returns that day's page; month like 2026-03 returns its pages, latest 20000 chars. E.g. ~2026-03-14~",
    )
    expect(section).toContain("~recent~ returns latest diary entries, across days, newest last; whatever is already above is left out\n")
    expect(section).toContain("~yesterday~")
    expect(section).toContain("~recall <words>~")
    expect(section, "nothing in the prompt suggests grep").not.toMatch(/regular expression|regex|grep|\|/)
    expect(section).toContain("~date~ today's date and weekday")
    expect(section).toContain("~time~ time of day")
    expect(section).toContain("Diary is long-term memory: one page per day")
    expect(section).toContain("search diary first, even unasked")
    expect(section, "examples must never match what the live probes ask").not.toMatch(/penicillin|allerg|antibiotic|flowerpot|dentist/i)
    expect(section).toContain(
      "~2026-03-14~ returns Recalled `2026-03-14 18:40:05 - Reminder: Nancy's flight lands Friday at 18:20; asked for a lift [Nancy, flight, airport, lift].`",
    )
    expect(section).not.toMatch(/\bengrams?\b|\btags?\b|~#/)
    expect(section).not.toContain("new Date()")
  })

  test("the examples name the operator, so they plant no fact about anyone else", () => {
    const section = Visceral.promptSection(DIARY, "Nancy")!
    expect(section).toContain("Before answering about Nancy's life")
    expect(section).not.toContain(Visceral.OPERATOR)
    expect(section).not.toMatch(/\bAna\b|\buser\b/i)
    expect(Visceral.soughtAsTool(DIARY, "tool_search", { query: "read my diary" }, "Nancy")).not.toContain(Visceral.OPERATOR)
  })

  test("without the diary the clock viscerals stay and the diary line goes", () => {
    const section = Visceral.promptSection(Visceral.enabled({ ...Visceral.NONE, calc: true }), "Nancy")!
    expect(section).toContain("~date~")
    expect(section).not.toContain("remember")
    expect(section).not.toContain("diary")
  })
})

describe("a whole month comes back up to its latest characters", () => {
  const monthOfPages = (days: number, size: number) => {
    const store = memoryStore()
    for (let date = 1; date <= days; date++) {
      const at = new Date(2026, 2, date, 9, 0).getTime()
      seed(store, `day ${date} ${"x".repeat(size)}`, at)
    }
    return hostOf(bookAt(() => NOW, store))
  }

  test("the default page holds 2000 characters, and a month read stops at 20000", () => {
    expect(Diary.DEFAULT_CAPS.chars).toBe(2000)
    expect(Diary.MONTH_CHARS).toBe(20_000)
    expect(Diary.monthOf("2026-3")).toBe("2026-03")
    expect(Diary.monthOf("2026-13")).toBeUndefined()
    expect(Diary.monthOf("2026-03-14")).toBeUndefined()
  })

  test("a month that fits comes back whole, in date order, with no note", () => {
    const result = answer(monthOfPages(5, 100), "~2026-03~")
    expect(result.match(/2026-03-\d\d/g)).toEqual(["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05"])
    expect(result).not.toContain("more page")
  })

  test("a larger month brings back its latest days and says which earlier ones were left out", () => {
    const result = answer(monthOfPages(31, 900), "~2026-03~")
    const days = result.match(/(?<=`)2026-03-\d\d(?= )/g) ?? []
    expect(days[0]).toBe("2026-03-11")
    expect(days.at(-1)).toBe("2026-03-31")
    expect(result).toContain(
      "2026-03 has 10 more pages, 2026-03-01 to 2026-03-10, not brought back: only the latest 20000 characters of a month come at once; ask for one of those days by its date to read it.",
    )
  })

  test("recall of a month reads the month, not ten search hits", () => {
    expect(answer(monthOfPages(31, 100), "~recall 2026-03~").match(/(?<=`)2026-03-\d\d(?= )/g)?.length).toBe(31)
    expect(canonical(answer(monthOfPages(1, 100), "~2026-04~"))).toBe(" Nothing.")
  })

  test("the latest page alone always comes back, even past the budget", () => {
    const pages = [{ text: "a".repeat(10) }, { text: "b".repeat(30_000) }]
    expect(Diary.latestWithin(pages)).toEqual({ shown: [pages[1]], left: [pages[0]] })
  })
})
