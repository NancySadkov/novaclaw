import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { HttpApi } from "effect/unstable/httpapi"
import { Recurrence } from "@novaclaw/core/schedule/recurrence"
import { CreateInput as WireCreateInput, Recurrence as WireRecurrence } from "@novaclaw/protocol/groups/schedule"
import { ScheduleApi } from "../handler-api"


const decode = <S extends Schema.Top>(schema: S, value: unknown): { ok: boolean; message: string } => {
  try {
    Schema.decodeUnknownSync(schema as unknown as Schema.Decoder<unknown>)(value)
    return { ok: true, message: "" }
  } catch (error) {
    return { ok: false, message: String((error as Error).message).replace(/\s+/g, " ") }
  }
}

const servedCreatePayload = (() => {
  let found: Schema.Top | undefined
  HttpApi.reflect(ScheduleApi, {
    onGroup() {},
    onEndpoint({ endpoint }) {
      if (endpoint.name === "schedule.create") found = endpoint.payload.get("application/json")?.schemas[0]
    },
  })
  return found
})()

const servedCreateSuccess = (() => {
  let found: Schema.Top | undefined
  HttpApi.reflect(ScheduleApi, {
    onGroup() {},
    onEndpoint({ endpoint }) {
      if (endpoint.name === "schedule.create") found = [...endpoint.success][0]
    },
  })
  return found
})()

const AFTER = Date.UTC(2026, 0, 1, 0, 0)
const base = { prompt: "write the morning report", tzOffsetMin: 60 }
const at = (hour: number, minute: number) => ({ hour, minute })

const RUNNABLE: ReadonlyArray<{ readonly label: string; readonly recurrence: unknown }> = [
  { label: "once, later today", recurrence: { kind: "once", at: AFTER + 60_000 } },
  { label: "daily at midnight", recurrence: { kind: "daily", time: at(0, 0) } },
  { label: "daily at 23:59", recurrence: { kind: "daily", time: at(23, 59) } },
  { label: "daily in Berlin", recurrence: { kind: "daily", time: at(1, 0), zone: "Europe/Berlin" } },
  ...[0, 1, 2, 3, 4, 5, 6].map((day) => ({
    label: `weekly on weekday ${day}`,
    recurrence: { kind: "weekly", time: at(9, 0), weekdays: [day] },
  })),
  { label: "weekly on every weekday", recurrence: { kind: "weekly", time: at(9, 0), weekdays: [0, 1, 2, 3, 4, 5, 6] } },
  { label: "monthly on the 1st", recurrence: { kind: "monthly", time: at(9, 0), day: 1 } },
  { label: "monthly on the 31st", recurrence: { kind: "monthly", time: at(9, 0), day: 31 } },
  { label: "yearly in January", recurrence: { kind: "yearly", time: at(9, 0), month: 1, day: 1 } },
  { label: "yearly in December", recurrence: { kind: "yearly", time: at(9, 0), month: 12, day: 31 } },
  { label: "yearly on Feb 29", recurrence: { kind: "yearly", time: at(9, 0), month: 2, day: 29 } },
]

const UNRUNNABLE: ReadonlyArray<{ readonly label: string; readonly recurrence: unknown; readonly names: string }> = [
  { label: "weekday 7", recurrence: { kind: "weekly", time: at(9, 0), weekdays: [7] }, names: "weekdays" },
  { label: "weekday -1", recurrence: { kind: "weekly", time: at(9, 0), weekdays: [-1] }, names: "weekdays" },
  { label: "no weekdays at all", recurrence: { kind: "weekly", time: at(9, 0), weekdays: [] }, names: "weekdays" },
  { label: "hour 24", recurrence: { kind: "daily", time: at(24, 0) }, names: "hour" },
  { label: "hour 25", recurrence: { kind: "daily", time: at(25, 0) }, names: "hour" },
  { label: "hour -1", recurrence: { kind: "daily", time: at(-1, 0) }, names: "hour" },
  { label: "minute 60", recurrence: { kind: "daily", time: at(9, 60) }, names: "minute" },
  { label: "fractional hour", recurrence: { kind: "daily", time: at(9.5, 0) }, names: "hour" },
  { label: "monthly day 0", recurrence: { kind: "monthly", time: at(9, 0), day: 0 }, names: "day" },
  { label: "monthly day 32", recurrence: { kind: "monthly", time: at(9, 0), day: 32 }, names: "day" },
  { label: "yearly month 0", recurrence: { kind: "yearly", time: at(9, 0), month: 0, day: 1 }, names: "month" },
  { label: "yearly month 13", recurrence: { kind: "yearly", time: at(9, 0), month: 13, day: 1 }, names: "month" },
  { label: "hour NaN", recurrence: { kind: "daily", time: { hour: "NaN", minute: 0 } }, names: "hour" },
  { label: "once at NaN", recurrence: { kind: "once", at: "NaN" }, names: "at" },
  { label: "once at Infinity", recurrence: { kind: "once", at: "Infinity" }, names: "at" },
]

describe("the schedule wire's runnable domain", () => {
  test("the served create endpoint is the schema this file checks", () => {
    expect(servedCreatePayload).toBeDefined()
    expect(servedCreateSuccess).toBeDefined()
    for (const { label, recurrence } of RUNNABLE)
      expect(decode(servedCreatePayload!, { ...base, recurrence }).ok, `served accepts ${label}`).toBe(true)
    for (const { label, recurrence } of UNRUNNABLE)
      expect(decode(servedCreatePayload!, { ...base, recurrence }).ok, `served refuses ${label}`).toBe(false)
  })

  test("every recurrence the wire accepts, the engine can run", () => {
    const neverFires: string[] = []
    for (const { label, recurrence } of RUNNABLE) {
      const decoded = Schema.decodeUnknownSync(WireCreateInput)({ ...base, recurrence })
      const fire = Recurrence.nextFire(decoded.recurrence, AFTER, decoded.tzOffsetMin ?? 0)
      if (fire === null || !Number.isFinite(fire) || fire <= AFTER) neverFires.push(`${label} -> ${fire}`)
    }
    expect(neverFires).toEqual([])
  })

  test("a recurrence the engine cannot run is refused, and the refusal names the field", () => {
    const accepted: string[] = []
    const unnamed: string[] = []
    for (const { label, recurrence, names } of UNRUNNABLE) {
      const result = decode(WireRecurrence, recurrence)
      if (result.ok) accepted.push(label)
      else if (!result.message.includes(names)) unnamed.push(`${label} -> ${result.message}`)
    }
    expect(accepted).toEqual([])
    expect(unnamed).toEqual([])
  })

  test("the values the wire refuses are the ones the engine could not have run", () => {
    const enginesVerdict = [
      Recurrence.nextFire({ kind: "weekly", time: at(9, 0), weekdays: [7 as never] }, AFTER),
      Recurrence.nextFire({ kind: "weekly", time: at(9, 0), weekdays: [] }, AFTER),
      Recurrence.nextFire({ kind: "monthly", time: at(9, 0), day: 0 }, AFTER),
      Recurrence.nextFire({ kind: "once", at: Number.NaN }, AFTER),
      Recurrence.nextFire({ kind: "daily", time: at(Number.NaN, 0) }, AFTER),
    ]
    expect(enginesVerdict).toEqual([null, null, null, null, null])
  })

  test("an out-of-domain timezone offset is refused too", () => {
    expect(
      decode(WireCreateInput, { ...base, tzOffsetMin: "NaN", recurrence: { kind: "daily", time: at(9, 0) } }).ok,
    ).toBe(false)
    expect(
      decode(WireCreateInput, { ...base, tzOffsetMin: 99_999, recurrence: { kind: "daily", time: at(9, 0) } }).ok,
    ).toBe(false)
    expect(
      decode(WireCreateInput, { ...base, tzOffsetMin: -720, recurrence: { kind: "daily", time: at(9, 0) } }).ok,
    ).toBe(true)
  })
})
