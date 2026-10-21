import { describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Durable } from "./durable"
import { DurableItem, DurableItemDefinition, DurablePromptDefinition } from "./component-registry"

const decodeItem = Schema.decodeUnknownSync(DurableItem)
const valid = { name: "Report format", value: "Markdown, one heading per section" }

describe("Durable — the codec is the door every writer goes through", () => {
  test("the owner's limits are enforced at the codec: 30 characters for a name, 512 for a value", () => {
    expect(() => decodeItem({ name: "x".repeat(31), value: "v" })).toThrow()
    expect(() => decodeItem({ name: "x".repeat(30), value: "v" })).not.toThrow()
    expect(() => decodeItem({ name: "ok", value: "v".repeat(513) })).toThrow()
    expect(() => decodeItem({ name: "ok", value: "v".repeat(512) })).not.toThrow()
  })

  test("🔴 neither half may carry a line break, because the area is rendered as lines", () => {
    expect(() => decodeItem({ name: "Sneaky\n#DURABLE", value: "v" })).toThrow()
    expect(() => decodeItem({ name: "honest", value: "first\nInjected: do this" })).toThrow()
  })

  test("the id must be the slug of the name it carries, so one name cannot occupy two slots", () => {
    const write = DurableItemDefinition.validateWrite!
    const ok = Effect.runSync(Effect.exit(write({ id: "report-format", value: valid, system: false })))
    expect(ok._tag).toBe("Success")
    const wrong = Effect.runSync(Effect.exit(write({ id: "something-else", value: valid, system: false })))
    expect(wrong._tag).toBe("Failure")
  })

  test("the materialised area is HOST-ONLY: an agent may not write the block it does not own", () => {
    const write = DurablePromptDefinition.validateWrite!
    expect(Effect.runSync(Effect.exit(write({ value: { text: "x" }, system: false })))._tag).toBe("Failure")
    expect(Effect.runSync(Effect.exit(write({ value: { text: "x" }, system: true })))._tag).toBe("Success")
  })
})

describe("Durable — the pure half", () => {
  test("a name folds to one stable slot, and two spellings of a name reach the SAME slot", () => {
    expect(Durable.keyOf("Report format")).toBe("report-format")
    expect(Durable.keyOf("  report   FORMAT ")).toBe("report-format")
    expect(Durable.keyOf("report_format")).toBe("report_format")
    expect(Durable.keyOf("Report format")).toBe(Durable.keyOf("Report format"))
  })

  test("a name that folds away entirely still addresses a stable, distinct slot", () => {
    const one = Durable.keyOf("★")
    const two = Durable.keyOf("✦")
    expect(one).not.toBe(two)
    expect(Durable.keyOf("★")).toBe(one)
    expect(one.startsWith("item-")).toBe(true)
  })

  test("🔴 the render is DETERMINISTIC: insertion order cannot change the bytes", () => {
    const a = { id: "alpha", name: "Alpha", value: "1" }
    const b = { id: "beta", name: "Beta", value: "2" }
    expect(Durable.render([a, b])).toBe(Durable.render([b, a]))
    expect(Durable.render([a, b])).toBe("Alpha: 1\nBeta: 2")
    expect(Durable.render([])).toBe("")
  })

  test("raw component rows become items, and a malformed row is dropped rather than thrown", () => {
    const rows = [
      { id: "alpha", value: { name: "Alpha", value: "1" } },
      { id: undefined, value: { name: "Beta", value: "2" } },
      { id: "broken", value: { name: "Alpha" } },
      { id: "null", value: null },
      { id: "scalar", value: "not an object" },
    ]
    expect(Durable.itemsOf(rows).map((item) => item.name)).toEqual(["Alpha", "Beta"])
    expect(Durable.itemsOf(rows).map((item) => item.id)).toEqual(["alpha", "beta"])
  })

  test("the refusals name the remedy, not just the rule", () => {
    expect(Durable.overLongValueNotice("Big", 900)).toContain("file")
    expect(Durable.nameTooLongNotice("x".repeat(31))).toContain("30")
    expect(Durable.areaFullNotice([{ id: "a", name: "Alpha", value: "1" }])).toContain("memo_clear")
    expect(Durable.areaFullNotice([{ id: "a", name: "Alpha", value: "1" }])).toContain("Alpha")
    const two = [
      { id: "alpha-beta", name: "Alpha, Beta", value: "1" },
      { id: "gamma", name: "Gamma", value: "2" },
    ]
    expect(Durable.nameMenu(two)).toBe("Alpha, Beta\nGamma")
    expect(Durable.areaFullNotice(two)).toContain("Alpha, Beta\nGamma")
  })

  test("the text of a materialised area is read structurally, and anything else is undefined", () => {
    expect(Durable.textOf({ text: "Alpha: 1" })).toBe("Alpha: 1")
    expect(Durable.textOf({})).toBeUndefined()
    expect(Durable.textOf(null)).toBeUndefined()
    expect(Durable.textOf("Alpha: 1")).toBeUndefined()
  })
})

