import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { InstanceClock } from "@novaclaw/core/instance-clock"
import { Diary } from "@novaclaw/core/diary"
import { testEffect } from "./lib/effect"

const it = testEffect(Database.layerFromPath(":memory:"))
const DAY = 86_400_000

describe("the time colleagues live by", () => {
  it.effect("is the real time until a test moves it, and returns to it when the test lets go", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      expect(yield* InstanceClock.offset(db)).toBe(0)
      const target = Date.now() + 40 * DAY
      yield* InstanceClock.set(db, target)
      const moved = yield* InstanceClock.now(db)
      expect(Math.abs(moved - target)).toBeLessThan(2_000)
      const clock = InstanceClock.clockOf(yield* InstanceClock.offset(db))
      expect(Diary.dayAt(clock())).toBe(Diary.dayAt(target))
      yield* InstanceClock.set(db, Date.now() - 400 * DAY)
      expect(Diary.dayAt(yield* InstanceClock.now(db))).toBe(Diary.dayAt(Date.now() - 400 * DAY))
      yield* InstanceClock.set(db, undefined)
      expect(yield* InstanceClock.offset(db)).toBe(0)
    }),
  )

  it.effect("a diary written on a moved clock files each line under the moved day", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const store = Diary.store(db)
      const first = new Date(2027, 1, 1, 19).getTime()
      for (const day of [0, 1, 45]) {
        yield* InstanceClock.set(db, first + day * DAY)
        const clock = InstanceClock.clockOf(yield* InstanceClock.offset(db))
        yield* Diary.book({ store, agent: "agt_t", caps: Diary.DEFAULT_CAPS, clock }).remember(`lesson ${day}`)
      }
      expect((yield* store.list("agt_t")).map((page) => page.day)).toEqual(["2027-02-01", "2027-02-02", "2027-03-18"])
      yield* InstanceClock.set(db, undefined)
    }),
  )

  it.effect("only an instance allowed to simulate may move it; the flag is off unless serve turns it on", () =>
    Effect.sync(() => {
      expect(InstanceClock.isAllowed()).toBe(false)
    }),
  )
})
