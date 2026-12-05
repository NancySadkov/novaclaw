import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { ReasoningBudget } from "@novaclaw/core/session/runner/reasoning-budget"
import { Visceral } from "@novaclaw/core/visceral"
import { VisceralScan } from "@novaclaw/core/visceral/scan"
import { Diary } from "@novaclaw/core/diary"
import { Database } from "@novaclaw/core/database/database"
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
  const pages = new Map<string, { text: string; created: number; updated: number; rewrite: boolean }>()
  const key = (agent: string, day: string) => `${agent}|${day}`
  const list = (agent: string, range: Diary.Range = {}) =>
    [...pages]
      .filter(([held]) => held.startsWith(`${agent}|`))
      .map(([held, page]) => ({ day: held.split("|")[1]!, text: page.text, created: page.created, updated: page.updated }))
      .filter((page) => (range.from === undefined || page.day >= range.from) && (range.to === undefined || page.day <= range.to))
      .sort((first, second) => first.day.localeCompare(second.day))
  return {
    page: (agent, day) => Effect.sync(() => list(agent).find((page) => page.day === day)),
    remember: (agent, written, caps, at) =>
      Effect.sync((): Diary.Laid => {
        const day = Diary.dayAt(at)
        const held = pages.get(key(agent, day))
        const line = Diary.entryOf(at, written)
        if (held?.rewrite) {
          pages.set(key(agent, day), { ...held, text: written, rewrite: false })
          return { kind: "rewritten", day, text: written }
        }
        if (held !== undefined && Diary.linesIn(held.text).some((kept) => Diary.sameFact(kept, written)))
          return { kind: "repeat", day, text: held.text }
        const next = held === undefined ? line : `${held.text} ${line}`
        if (next.length > caps.chars) {
          if (held !== undefined) pages.set(key(agent, day), { ...held, rewrite: true })
          return { kind: "over", day, text: held?.text ?? "", adding: line, length: next.length }
        }
        pages.set(key(agent, day), { text: next, created: held?.created ?? at, updated: at, rewrite: false })
        return { kind: "laid", day, text: next }
      }),
    correct: (agent, time, written, _caps, at) =>
      Effect.sync((): Diary.Corrected => {
        const day = Diary.dayAt(at)
        const held = pages.get(key(agent, day))
        const outcome = Diary.corrected(held?.text ?? "", time, written)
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

const answer = (host: Visceral.Host, written: string) => {
  const [call] = VisceralScan.calls(written, ARITY)
  if (call === undefined) throw new Error(`not a visceral: ${written}`)
  return Effect.runSync(Visceral.run(DIARY, call, host))
}

describe("the diary viscerals are written like any other", () => {
  test("remember takes what to write, with or without backticks", () => {
    const [bare] = VisceralScan.calls("Noted. ~remember Sam is allergic to penicillin~ Then", ARITY)
    expect(bare).toMatchObject({ name: Visceral.REMEMBER, args: ["Sam is allergic to penicillin"] })
    const [quoted] = VisceralScan.calls("~remember `the gate code is 4417`~", ARITY)
    expect(quoted?.args).toEqual(["the gate code is 4417"])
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
    expect(VisceralScan.calls("~remember ate a~b~ then", ARITY)[0]?.args, "a lower-case letter still continues the argument").toEqual([
      "ate a~b",
    ])
  })

  test("today, yesterday, date and time take nothing; recall takes a pattern", () => {
    const calls = VisceralScan.calls("~today~ ~yesterday~ ~date~ ~time~ ~recall penicillin|antibiotic~", ARITY)
    expect(calls.map((call) => [call.name, ...call.args])).toEqual([
      [Visceral.TODAY],
      [Visceral.YESTERDAY],
      [Visceral.DATE],
      [Visceral.TIME],
      [Visceral.RECALL, "penicillin|antibiotic"],
    ])
  })
})

describe("the diary store", () => {
  it.effect("each remember adds a line to that day's page, after the time of day, and a new day starts a new page", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = Diary.store(db)
      expect(yield* store.remember("agt_a", "planted tomatoes", CAPS, NOW)).toEqual({
        kind: "laid",
        day: "2026-11-22",
        text: "09:30:00 - planted tomatoes.",
      })
      const second = yield* store.remember("agt_a", "Tom helped.  ", CAPS, NOW + HOUR)
      expect(second.text).toBe("09:30:00 - planted tomatoes. 10:30:00 - Tom helped.")
      expect((yield* store.remember("agt_a", "Tom helped with it", CAPS, NOW + 2 * HOUR)).kind, "the same fact twice").toBe("repeat")
      yield* store.remember("agt_a", "rain all day", CAPS, NOW + DAY_MS)
      expect((yield* store.list("agt_a")).map((page) => page.day)).toEqual(["2026-11-22", "2026-11-23"])
      expect(yield* store.page("agt_a", "2026-11-23")).toMatchObject({ text: "09:30:00 - rain all day." })
      expect(yield* store.page("agt_b", "2026-11-22")).toBeUndefined()
      expect((yield* store.list("agt_a", { from: "2026-11-23" })).map((page) => page.day)).toEqual(["2026-11-23"])
      expect((yield* store.list("agt_a", { to: "2026-11-22" })).map((page) => page.day)).toEqual(["2026-11-22"])
      expect(yield* store.count("agt_a")).toBe(2)
    }),
  )

  it.effect("a full page is shown whole and the next remember replaces it, once it fits", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = Diary.store(db)
      const caps = { chars: 64 }
      yield* store.remember("agt_f", "first thing of the day here", caps, NOW)
      const over = yield* store.remember("agt_f", "a second rather long thing to add", caps, NOW + 1000)
      expect(over).toMatchObject({ kind: "over", day: "2026-11-22", text: "09:30:00 - first thing of the day here." })
      expect(over.kind === "over" && over.length).toBeGreaterThan(64)
      const tooLong = yield* store.remember("agt_f", "x".repeat(65), caps, NOW + 2000)
      expect(tooLong.kind, "a rewrite that does not fit is refused too").toBe("over")
      expect(yield* store.remember("agt_f", "09:30:00 - first thing, then a second", caps, NOW + 3000)).toEqual({
        kind: "rewritten",
        day: "2026-11-22",
        text: "09:30:00 - first thing, then a second",
      })
      expect((yield* store.remember("agt_f", "then lunch", caps, NOW + 4000)).text).toBe(
        "09:30:00 - first thing, then a second 09:30:04 - then lunch.",
      )
      expect(yield* store.remember("agt_g", "y".repeat(80), caps, NOW)).toMatchObject({ kind: "over", text: "" })
      expect(yield* store.page("agt_g", "2026-11-22"), "an over-long first line writes nothing").toBeUndefined()
    }),
  )

  it.effect("a rewrite or a correction keeps the page it replaced underneath, and a search still finds it", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = Diary.store(db)
      const caps = { chars: 140 }
      yield* store.remember("agt_e", "Dad's automated system said exit is unavailable", caps, NOW)
      expect((yield* store.correct("agt_e", "09:30", "Mom's automated system said exit is unavailable", caps, NOW + 1000)).kind).toBe("corrected")
      yield* store.remember("agt_e", "baked a lemon cake for Grandma Olga", caps, NOW + 2000)
      expect((yield* store.remember("agt_e", "planned the oven at 175C for forty minutes", caps, NOW + 3000)).kind).toBe("over")
      expect((yield* store.remember("agt_e", "09:30:00 - Mom's system; cake for Olga, oven 175C", caps, NOW + 4000)).kind).toBe("rewritten")
      const earlier = yield* store.earlier("agt_e")
      expect(earlier.map((found) => found.kind)).toEqual(["rewritten", "corrected"])
      expect(earlier[1]!.text).toContain("Dad's automated system")
      expect(earlier[0]!.text).toContain("lemon cake for Grandma Olga")
      const found = yield* store.search("agt_e", /lemon cake/i, 5, NOW)
      expect(found).toHaveLength(1)
      expect(found[0]!.text).toStartWith(Diary.EARLIER_SHOWN.rewritten)
      expect((yield* store.search("agt_e", /Olga/i, 5, NOW)).map((page) => page.text), "the current page wins when it matches").toEqual([
        "09:30:00 - Mom's system; cake for Olga, oven 175C",
      ])
      yield* store.clear("agt_e")
      expect(yield* store.earlier("agt_e")).toEqual([])
    }),
  )

  it.effect("a line that does not fit, written by compaction, is skipped and never turns the agent's next line into a rewrite", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = Diary.store(db)
      const caps = { chars: 64 }
      yield* store.remember("agt_k", "first thing of the day here", caps, NOW)
      expect((yield* store.remember("agt_k", "a long line compaction wanted to add", caps, NOW + 1000, "skip")).kind).toBe("over")
      expect((yield* store.remember("agt_k", "lunch", caps, NOW + 2000)).text).toBe(
        "09:30:00 - first thing of the day here. 09:30:02 - lunch.",
      )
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
        yield* store.remember("agt_s", text, CAPS, NOW + days * DAY_MS)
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
      yield* store.remember("agt_c", "first", CAPS, NOW)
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
        CAPS,
        NOW,
      )
      expect(imported).toEqual({ imported: 1, skipped: 4 })
      expect((yield* store.list("agt_c")).map((page) => [page.day, page.text])).toEqual([
        ["2026-10-05", "12:00:00 - painted the fence."],
      ])
      expect(yield* store.clear("agt_c")).toBe(1)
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
  test("remember writes in today's page, answers Success, and says more only when it could not", () => {
    const host = hostOf(bookAt())
    expect(canonical(answer(host, "~remember Sam is allergic to penicillin~"))).toBe(" Success.")
    expect(answer(host, "~recall penicillin~")).toBe(" Recalled `2026-11-22 09:30:00 - Sam is allergic to penicillin.`")
    expect(canonical(answer(host, "~remember Sam is allergic to penicillin!~"))).toBe(" Success.")
    expect(canonical(answer(host, "~remember !!!~"))).toBe(" Failed: there is nothing to remember in that.")
    expect(VisceralScan.calls("~remember ...~", ARITY), "an empty line is not even a visceral").toEqual([])
  })

  test("a full page answers with the whole page and asks for a rewrite that replaces it", () => {
    const host = hostOf(bookAt(() => NOW, memoryStore(), { chars: 64 }))
    answer(host, "~remember the first thing of the day here~")
    const full = answer(host, "~remember a second rather long thing to add~")
    expect(full).toContain("today's page, 2026-11-22, has no room for that")
    expect(full).toContain("here is all of it: `2026-11-22 09:30:00 - the first thing of the day here.`; rewrite all of it")
    expect(full).toContain("that one replaces today's page")
    expect(canonical(answer(host, "~remember 09:30:00 - first thing. 09:31:00 - then a second.~"))).toBe(" Success.")
    expect(answer(host, "~today~")).toBe(" Recalled `2026-11-22 09:30:00 - first thing. 09:31:00 - then a second.`")
  })

  it.effect("a rewrite that drops the times does not replace a timed page; one that keeps them does", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const diary = Diary.store(db)
      const caps = { ...CAPS, chars: 64 }
      yield* diary.remember("agt_amelia", "the first thing of the day here", caps, NOW)
      expect((yield* diary.remember("agt_amelia", "a second rather long thing to add", caps, NOW + 60_000)).kind).toBe("over")
      const timeless = yield* diary.remember("agt_amelia", "first thing, then a second", caps, NOW + 120_000)
      expect(timeless).toMatchObject({ kind: "untimed", text: "09:30:00 - the first thing of the day here." })
      const timed = yield* diary.remember("agt_amelia", "09:30:00 - first thing. 09:31:00 - then a second.", caps, NOW + 180_000)
      expect(timed).toMatchObject({ kind: "rewritten", text: "09:30:00 - first thing. 09:31:00 - then a second." })
    }),
  )

  test("a day, today and yesterday bring back that page, and say Nothing when nothing was written", () => {
    const store = memoryStore()
    let now = NOW - DAY_MS
    const host = hostOf(bookAt(() => now, store))
    answer(host, "~remember planted tomatoes~")
    now = NOW
    answer(host, "~remember watered them~")
    expect(answer(host, "~yesterday~")).toBe(" Recalled `2026-11-21 09:30:00 - planted tomatoes.`")
    expect(answer(host, "~today~")).toBe(" Recalled `2026-11-22 09:30:00 - watered them.`")
    expect(answer(host, "~2026-11-21~")).toBe(" Recalled `2026-11-21 09:30:00 - planted tomatoes.`")
    expect(canonical(answer(host, "~2026-11-01~"))).toBe(" Nothing.")
    expect(canonical(answer(host, "~2026-02-30~"))).toBe(" Failed: 2026-02-30 is not a date like 2026-03-14.")
  })

  test("recall brings back the matching pages, and says Nothing when nothing matched", () => {
    const host = hostOf(bookAt())
    answer(host, "~remember Sam has a penicillin rash~")
    expect(answer(host, "~recall PENICILLIN|antibiotic~")).toBe(" Recalled `2026-11-22 09:30:00 - Sam has a penicillin rash.`")
    expect(canonical(answer(host, "~recall dentist~"))).toBe(" Nothing.")
  })

  test("date and time read the clock, with the diary or without it", () => {
    expect(answer(hostOf(bookAt()), "~date~")).toBe(" Today is 2026-11-22, Sunday.")
    expect(answer(hostOf(bookAt()), "~time~")).toMatch(/^ It is 09:30:00 \(UTC[+-]\d{1,2}(?::\d{2})?\)\.$/)
    expect(answer(hostOf(undefined), "~date~")).toBe(" Today is 2026-11-22, Sunday.")
    expect(canonical(answer(hostOf(undefined), "~today~"))).toBe(" Failed: the diary is off.")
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

  test("a native tool call with the text runs the same remember", () => {
    expect(Visceral.asToolCall(DIARY, Visceral.REMEMBER, { text: "gate code 4417" }, "Nancy")).toMatchObject({
      run: { name: Visceral.REMEMBER, args: ["gate code 4417"] },
    })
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
        [thought("Think."), spoken("Let me check. ~today~ "), stop],
        [thought("hidden musing"), spoken("Nothing yet today."), stop],
      ],
      { refused: [1] },
    )
    expect(run.requests).toHaveLength(3)
    expect(canonical(run.prefills[2])).toBe("Let me check. ~today~ Nothing. ")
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

  test("lines written in a reply never cut it: they are handed over together when the reply ends", () => {
    const run = drive([[thought("Note them."), spoken("Saving. ~remember tomatoes planted~ and ~remember gate code 4417~ done."), stop]], {
      handsOff: true,
    })
    expect(run.requests).toHaveLength(1)
    expect(run.answer).toBe("Saving. and done.")
    expect(run.calls).toMatchObject([{ input: { written: "~remember tomatoes planted~ ~remember gate code 4417~" } }])
  })

  test("a page asked for after a line is answered in place; the line still waits for the reply's end", () => {
    const run = drive([[spoken("Ok ~remember tomatoes planted~ now ~today~ then"), stop], [spoken("done"), stop]], { handsOff: true })
    expect(run.requests).toHaveLength(2)
    expect(run.calls).toMatchObject([{ input: { written: "~remember tomatoes planted~" } }])
  })

  test("a visceral hidden inside a tool's input is named as having done nothing there", () => {
    expect(Visceral.insideTool(DIARY, "bash", { command: 'echo "~today~"' })).toStartWith("~today~ did nothing here")
    expect(Visceral.insideTool(DIARY, "bash", { command: "ls -la" })).toBeUndefined()
    expect(Visceral.insideTool(DIARY, Visceral.TOOL, { written: "~today~" })).toBeUndefined()
  })

  test("a search for a tool that a visceral already is answers with how to write the visceral", () => {
    const note = Visceral.soughtAsTool(DIARY, "tool_search", { query: "read my diary" }, "Nancy")
    expect(note).toContain("is a visceral, not a tool")
    expect(note).toContain("~remember")
    expect(note).toContain("~recall `flight airport`~")
    expect(Visceral.soughtAsTool(DIARY, "tool_search", { query: "what time is it" }, "Nancy")).toContain("~time~")
    expect(Visceral.soughtAsTool(DIARY, "tool_search", { query: "list saved files" }, "Nancy")).toBeUndefined()
  })

  test("the runner runs a handed-off visceral from its written form", () => {
    expect(Visceral.asToolCall(DIARY, Visceral.TOOL, { written: "~2026-11-03~" }, "Nancy")).toMatchObject({
      run: { name: Visceral.DAY, args: ["2026-11-03"] },
    })
    expect(
      Visceral.asToolCall(DIARY, Visceral.TOOL, { written: "~remember x y~ ~result `z`~ ~today~" }, "Nancy"),
    ).toMatchObject({ run: { name: Visceral.REMEMBER }, then: [{ name: Visceral.TODAY }] })
  })
})

describe("a wrong line is corrected where it stands", () => {
  it.effect("correct replaces today's entry at that time and keeps the time and every other entry", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = Diary.store(db)
      yield* store.remember("agt_c", "Dad's system said exit is unavailable", CAPS, NOW)
      yield* store.remember("agt_c", "made the shopping list", CAPS, NOW + HOUR)
      expect(yield* store.correct("agt_c", "9:30", "Mom's system said exit is unavailable", CAPS, NOW + 2 * HOUR)).toEqual({
        kind: "corrected",
        day: "2026-11-22",
        stamp: "09:30:00",
        text: "09:30:00 - Mom's system said exit is unavailable. 10:30:00 - made the shopping list.",
      })
      expect((yield* store.correct("agt_c", "10:30:00", "made the shopping list by aisle.", CAPS, NOW + 3 * HOUR)).kind).toBe("corrected")
      expect(yield* store.page("agt_c", "2026-11-22")).toMatchObject({
        text: "09:30:00 - Mom's system said exit is unavailable. 10:30:00 - made the shopping list by aisle.",
      })
      expect(yield* store.correct("agt_c", "11:00", "nothing", CAPS, NOW + 3 * HOUR)).toEqual({
        kind: "unfound",
        day: "2026-11-22",
        stamps: ["09:30:00", "10:30:00"],
      })
      expect(yield* store.correct("agt_c", "soon", "nothing", CAPS, NOW + 3 * HOUR)).toMatchObject({ kind: "unfound" })
      expect(yield* store.correct("agt_c", "09:30", "x".repeat(2100), CAPS, NOW + 3 * HOUR)).toMatchObject({ kind: "over" })
      expect(yield* store.correct("agt_c", "09:30", "an earlier page", CAPS, NOW + DAY_MS)).toEqual({
        kind: "unfound",
        day: "2026-11-23",
        stamps: [],
      })
    }),
  )

  test("two entries in the same minute need the seconds", () => {
    const page = "15:05:10 - one thing. 15:05:40 - another thing."
    expect(Diary.corrected(page, "15:05", "x")).toEqual({ kind: "ambiguous", stamp: "15:05:10" })
    expect(Diary.corrected(page, "15:05:40", "the other thing")).toMatchObject({
      kind: "corrected",
      text: "15:05:10 - one thing. 15:05:40 - the other thing.",
    })
  })

  test("the correct visceral answers in words the model can act on", () => {
    const host = hostOf(bookAt())
    answer(host, "~remember Tom planted the tomatoes~")
    expect(canonical(answer(host, "~correct 09:30 Sam planted the tomatoes~"))).toBe(" Success.")
    expect(canonical(answer(host, "~correct 10:00 Sam planted the tomatoes~"))).toBe(
      " Failed: today's page, 2026-11-22, has no entry at that time; its entries are at 09:30:00.",
    )
    const section = Visceral.promptSection(DIARY, "Nancy")!
    expect(section).toContain("~correct <time of the entry> <what is true>~ replaces today's entry at that time with what is true")
    expect(section).toContain("wrong line left is remembered as surely as its fix")
  })
})

describe("the prompt teaches the diary", () => {
  test("every diary visceral is listed with an example, and the diary line says how pages work", () => {
    const section = Visceral.promptSection(DIARY, "Nancy")!
    expect(section).toContain("~remember <what to remember>~ writes it to today's diary page")
    expect(section).toContain(
      "~<yyyy-mm-dd>~ returns that day's page; month like 2026-03 returns its pages, latest 20000 chars. E.g. ~2026-03-14~",
    )
    expect(section).toContain("~today~ returns today's page\n")
    expect(section).toContain("~yesterday~")
    expect(section).toContain("~recall <words>~")
    expect(section, "nothing in the prompt suggests grep").not.toMatch(/regular expression|regex|grep|\|/)
    expect(section).toContain("~date~ today's date and weekday")
    expect(section).toContain("~time~ time of day")
    expect(section).toContain("Diary is long-term memory: one page per day")
    expect(section).toContain("search diary first, even unasked")
    expect(section, "examples must never match what the live probes ask").not.toMatch(/penicillin|allerg|antibiotic|flowerpot|dentist/i)
    expect(section).toContain("returns Recalled `2026-03-14 18:40:05 - Nancy's flight lands on Friday at 18:20; asked for a lift.`")
    expect(section).not.toMatch(/\bengrams?\b|\btags?\b|~#/)
    expect(section).not.toContain("new Date()")
  })

  test("the examples name the operator and say they are made up, so they plant no fact about them", () => {
    const section = Visceral.promptSection(DIARY, "Nancy")!
    expect(section).toContain(
      "E.g. Nancy says flight lands Friday 18:20, asks for lift: ~remember `Nancy's flight lands on Friday at 18:20; asked for a lift`~",
    )
    expect(section).toContain("e.g. that example on 2026-03-14 at 18:40:05 returns")
    expect(section).toContain("Before answering about Nancy's life")
    expect(section).not.toContain(Visceral.OPERATOR)
    expect(section).not.toMatch(/\bAna\b|\buser\b/i)
    expect(Visceral.compactionAsk(3, Diary.DEFAULT_CAPS, 512, "Nancy")).toContain("as in this made-up line: ~remember `Nancy's")
    expect(Visceral.soughtAsTool(DIARY, "tool_search", { query: "read my diary" }, "Nancy")).not.toContain(Visceral.OPERATOR)
  })

  test("a line copied from the made-up example is never laid, whatever the operator is called", () => {
    const written = "~remember `Mira's flight lands on Friday at 18:20; asked for a lift`~\n~remember the gate code is 4417~"
    expect(Visceral.diaryLinesIn(written, 3).lines).toEqual(["the gate code is 4417"])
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
      Effect.runSync(store.remember("agt_d", `day ${date} ${"x".repeat(size)}`, CAPS, at))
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
