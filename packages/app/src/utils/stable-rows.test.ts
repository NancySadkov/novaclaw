import { describe, expect, test } from "bun:test"
import { stableRowsOf, type SeenRows } from "./stable-rows"


interface Row {
  readonly id: string
  readonly title: string
  readonly startedAt: number
  readonly state?: string
}

const row = (id: string, over: Partial<Row> = {}): Row => ({ id, title: id, startedAt: 1, state: "busy", ...over })

const options = {
  key: (item: Row) => item.id,
  fields: ({ id, title, startedAt }: Row) => ({ id, title, startedAt }),
  project: ({ id, title, startedAt }: Row): Row => ({ id, title, startedAt }),
}

const poll = () => {
  const seen: SeenRows<Row> = new Map()
  return { answer: (rows: readonly Row[]) => stableRowsOf(seen, rows, options), seen }
}

describe("a polled list keeps its rows' identity", () => {
  test("an UNCHANGED poll returns the very same items, so <For> reuses the rows", () => {
    const { answer } = poll()
    const before = answer([row("a", { title: "Audit", state: "queued" })])
    const after = answer([row("a", { title: "Audit", state: "queued" })])
    expect(after).toHaveLength(1)
    expect(after[0]).toBe(before[0])
  })

  test("a field the row does NOT render cannot rebuild it", () => {
    const { answer } = poll()
    const before = answer([row("a", { title: "Audit", state: "queued" })])
    const after = answer([row("a", { title: "Audit", state: "busy" })])
    expect(after[0]).toBe(before[0])
    expect(after[0]).not.toHaveProperty("state")
  })

  test("a field the row DOES render does rebuild it", () => {
    const { answer } = poll()
    const before = answer([row("a", { title: "Audit" })])
    const after = answer([row("a", { title: "Audit the ledger" })])
    expect(after[0]).not.toBe(before[0])
    expect(after[0]?.title).toBe("Audit the ledger")
  })

  test("rows are tracked by their own key, so a worker leaving does not renamesake the rest", () => {
    const { answer } = poll()
    const before = answer([row("a"), row("b"), row("c")])
    const after = answer([row("a"), row("c")])
    expect(after[0]).toBe(before[0])
    expect(after[1]).not.toBe(before[1])
    expect(after.map((item) => item.id)).toEqual(["a", "c"])
  })

  test("an absent list is an empty list, never a stale one", () => {
    const { answer } = poll()
    answer([row("a")])
    expect(answer([])).toEqual([])
  })

  test("a list that empties and refills hands back FRESH rows for the returning worker", () => {
    const { answer } = poll()
    const first = answer([row("a", { title: "first" })])[0]
    expect(answer([])).toEqual([])
    expect(answer([row("a", { title: "first" })])[0]).not.toBe(first)
  })

  test("a long churn of leaving and returning rows leaves the survivors alone and forgets the rest", () => {
    const { answer, seen } = poll()
    const [survivor] = answer([row("a"), row("b"), row("c"), row("d")])
    for (const gone of ["b", "c", "d", "x", "y"]) {
      const during = answer([row("a"), row(gone)])
      expect(during[0]).toBe(survivor)
      answer([row("a")])
      expect(seen.size).toBe(1)
    }
  })
})
