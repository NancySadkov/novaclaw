import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Reminder } from "@novaclaw/core/reminder"
import * as ReminderRinger from "@novaclaw/core/reminder/ringer"
import { Senses } from "@novaclaw/core/visceral/senses"
import { Visceral } from "@novaclaw/core/visceral"
import { VisceralScan } from "@novaclaw/core/visceral/scan"
import { Database } from "@novaclaw/core/database/database"
import { testEffect } from "./lib/effect"
import { canonical } from "./lib/outcome"

const it = testEffect(Database.layerFromPath(":memory:"))
const at = (month: number, date: number, hour = 0, minute = 0, second = 0, year = 2026) =>
  new Date(year, month - 1, date, hour, minute, second).getTime()
const NOW = at(11, 24, 5, 30)

describe("reminder words", () => {
  test("seconds, times of day and date-times are read the way a model writes them", () => {
    expect(Reminder.secondsOf("600")).toBe(600)
    expect(Reminder.secondsOf("10m")).toBe(600)
    expect(Reminder.secondsOf("2h")).toBe(7200)
    expect(Reminder.secondsOf("0")).toBeUndefined()
    expect(Reminder.secondsOf("soon")).toBeUndefined()
    expect(Reminder.clockOf("7:05")).toEqual({ hour: 7, minute: 5, second: 0 })
    expect(Reminder.clockOf("24:00")).toBeUndefined()
    expect(Reminder.dateTimeOf("2026-12-01T09:00")).toBe(at(12, 1, 9))
    expect(Reminder.dateTimeOf("2026-12-01 09:00:30")).toBe(at(12, 1, 9, 0, 30))
    expect(Reminder.dateTimeOf("2026-12-01")).toBe(at(12, 1))
    expect(Reminder.dateTimeOf("2026-02-30T09:00")).toBeUndefined()
  })

  test("an alarm whose time has passed today rings tomorrow", () => {
    expect(Reminder.nextAlarm(NOW, { hour: 7, minute: 0, second: 0 })).toBe(at(11, 24, 7))
    expect(Reminder.nextAlarm(NOW, { hour: 5, minute: 0, second: 0 })).toBe(at(11, 25, 5))
  })

  test("repeats step by the calendar, and a month end holds to its day", () => {
    expect(Reminder.advanced(at(1, 31, 9), "daily")).toBe(at(2, 1, 9))
    expect(Reminder.advanced(at(1, 31, 9), "weekly")).toBe(at(2, 7, 9))
    expect(Reminder.advanced(at(1, 31, 9), "monthly", 31)).toBe(at(2, 28, 9))
    expect(Reminder.advanced(at(2, 28, 9), "monthly", 31)).toBe(at(3, 31, 9))
    expect(Reminder.advanced(at(11, 30, 9), "quarterly", 30)).toBe(at(2, 28, 9, 0, 0, 2027))
    expect(Reminder.advanced(at(2, 28, 9, 0, 0, 2028), "yearly", 29)).toBe(at(2, 28, 9, 0, 0, 2029))
    expect(Reminder.nextAfter(at(1, 1, 9), "weekly", at(1, 20))).toBe(at(1, 22, 9))
    expect(Reminder.nextAfter(at(1, 1, 9), "once", at(1, 20))).toBeUndefined()
  })

  test("when it rings is said plainly", () => {
    expect(Reminder.whenOf(NOW + 600_000, NOW)).toBe("at 2026-11-24 05:40:00, in 10 min")
    expect(Reminder.whenOf(NOW + 3 * 3_600_000 + 20 * 60_000, NOW)).toBe("at 2026-11-24 08:50:00, in 3 h 20 min")
    expect(Reminder.whenOf(NOW - 1000, NOW)).toBe("now, as 2026-11-24 05:29:59 has passed")
  })
})

describe("the reminder viscerals", () => {
  const DEFINITIONS = Visceral.enabled({ ...Visceral.NONE, reminders: true })
  const ARITY = Visceral.arityOf(DEFINITIONS)
  const hostOf = (book: Reminder.Book): Visceral.Host => ({
    showEmotion: () => Effect.void,
    react: () => Effect.succeed("reacted"),
    touch: () => Effect.void,
    act: () => Effect.void,
    evaluate: () => Effect.succeed({ value: "" }),
    reminders: book,
  })
  const run = (host: Visceral.Host, written: string) => {
    const [call] = VisceralScan.calls(written, ARITY)
    if (call === undefined) throw new Error(`not a visceral: ${written}`)
    return Visceral.run(DEFINITIONS, call, host)
  }

  it.effect("timer, alarm and schedule say when they ring; reprime and cancel work by id", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      let now = NOW
      const host = hostOf(Reminder.book({ db, agent: "agt_r", sessionID: "ses_r", clock: () => now }))
      expect(yield* run(host, "~timer 600 take the bread out~")).toBe(
        " Timer 1 set: it rings at 2026-11-24 05:40:00, in 10 min.",
      )
      expect(yield* run(host, "~alarm 07:30 water the tomatoes~")).toBe(
        " Alarm 2 set for 07:30: it rings at 2026-11-24 07:30:00, in 2 h.",
      )
      expect(yield* run(host, "~schedule 2026-12-01 09:00 weekly book the boiler service~")).toBe(
        " Schedule 3 set to repeat each week: it rings at 2026-12-01 09:00:00, in 7 days 3 h.",
      )
      expect(yield* run(host, "~schedule 2026-11-20T09:00 once pay the rent~")).toBe(
        " Schedule 4 set once: it rings now, as 2026-11-20 09:00:00 has passed.",
      )
      now += 700_000
      expect(yield* run(host, "~reprime 1~")).toBe(" Timer 1 primed again: it rings at 2026-11-24 05:51:40, in 10 min.")
      expect(canonical(yield* run(host, "~cancel 2~"))).toBe(" Success.")
      expect(canonical(yield* run(host, "~cancel 2~"))).toBe(" Success.")
      expect(canonical(yield* run(host, "~cancel 9~"))).toBe(" Failed: no reminder 9.")
      expect(canonical(yield* run(host, "~timer soon x~"))).toBe(" Failed: write how many seconds, like 600, not soon.")
    }),
  )

  test("the prompt teaches them without the words the live probes use", () => {
    const section = Visceral.promptSection(Visceral.enabled({ ...Visceral.NONE, reminders: true }), "Nancy")!
    expect(section).toContain("~timer <seconds> <what>~ sets timer. Ringing arrives by itself")
    expect(section).toContain("Nothing. after one that finds none, a short word like Done. when it simply happened, or Failed: and why; the wording varies")
    expect(section).toContain("~schedule <yyyy-mm-ddThh:mm> <once|daily|weekly|monthly|quarterly|yearly> <what>~")
    expect(section).toContain("~reprime <id>~")
    expect(section).toContain("~cancel <id>~")
    expect(section, "examples must never match the live scenarios").not.toMatch(/flight|airport|birthday|present|e-?mail|poke|pull/i)
    expect(section).not.toMatch(/\buser\b/i)
  })
})

describe("the ringer", () => {
  it.effect("a due reminder lands in its session's senses as a reminder mark, wakes it, and repeats or closes", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      let now = NOW
      const book = Reminder.book({ db, agent: "agt_ring", sessionID: "ses_ring", clock: () => now })
      yield* book.timer("60", "stir the soup")
      yield* book.schedule("2026-11-24T05:31", "daily", "feed the cat")
      yield* book.schedule("2026-11-24T05:30:30", "once", "call the plumber")
      yield* book.alarm("05:31", "open the window")
      yield* book.cancel("4")
      const woken: string[] = []
      const ring = (at: number) =>
        ReminderRinger.ring({
          db,
          now: at,
          viscerals: () => Effect.succeed(true),
          sessionFor: (reminder) => Effect.succeed(reminder.sessionID),
          wake: (sessionID) => Effect.sync(() => void woken.push(sessionID)),
        })
      expect(yield* ring(now)).toBe(0)
      now = NOW + 61_000
      expect(yield* ring(now)).toBe(3)
      expect(woken).toEqual(["ses_ring", "ses_ring", "ses_ring"])
      const felt = yield* Senses.take(db, "ses_ring", Date.now() + 10 * Senses.FRESH_MS)
      expect(felt.map((sensed) => sensed.source)).toEqual(["reminder", "reminder", "reminder"])
      expect(felt.map((sensed) => sensed.text)).toEqual([
        "~reminder schedule `now 2026-11-24, Tuesday, 05:31:01 - call the plumber`~",
        "~reminder timer `now 2026-11-24, Tuesday, 05:31:01 - stir the soup - think '~reprime 1~' to keep timer repeating every 60 seconds`~",
        "~reminder schedule `now 2026-11-24, Tuesday, 05:31:01 - feed the cat - think '~cancel 2~' to stop it repeating each day`~",
      ])
      const left = yield* Reminder.list(db, "agt_ring")
      expect(left.map((reminder) => [reminder.id, reminder.state, Reminder.stampOf(reminder.dueAt)])).toEqual([
        [1, "fired", "2026-11-24 05:31:00"],
        [2, "primed", "2026-11-25 05:31:00"],
        [3, "fired", "2026-11-24 05:30:30"],
        [4, "cancelled", "2026-11-24 05:31:00"],
      ])
      expect(yield* ring(now)).toBe(0)
    }),
  )

  test("a reminder reaches the model as its own mark, while other senses stay wrapped", () => {
    expect(
      Visceral.feltNotice([
        { source: "touch", text: "Nancy holds your hand" },
        { source: "reminder", text: "~reminder timer `x`~" },
      ]),
    ).toBe("*Nancy holds your hand* ~reminder timer `x`~")
  })
})

describe("the agent finds its reminders and the time it lives in", () => {
  test("searching tools for an alarm or a timer answers with the viscerals", () => {
    const definitions = Visceral.enabled({ ...Visceral.NONE, calc: true, reminders: true })
    const note = Visceral.soughtAsTool(definitions, "tool_search", { query: "set alarm or timer for a clock time" }, "Nancy")
    expect(note).toContain("is a visceral, not a tool")
    expect(note).toContain("~timer")
    expect(note).toContain("~alarm")
  })

  test("JavaScript sees the instance clock, and an explicit date stays as written", async () => {
    const { VisceralJavaScript } = await import("@novaclaw/core/visceral/javascript")
    const shift = new Date(2031, 5, 1, 12).getTime() - Date.now()
    expect(await VisceralJavaScript.evaluate("new Date().getFullYear()", undefined, undefined, shift)).toEqual({ value: "2031" })
    expect(await VisceralJavaScript.evaluate("new Date(2020, 0, 2).getFullYear()", undefined, undefined, shift)).toEqual({ value: "2020" })
    expect(VisceralJavaScript.clockPrelude(0)).toBe("")
  })
})
