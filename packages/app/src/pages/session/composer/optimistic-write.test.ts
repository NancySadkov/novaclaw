import { describe, expect, test } from "bun:test"

import { applyOptimistic } from "./optimistic-write"

describe("an optimistic control write", () => {
  const recorder = () => {
    const values: string[] = []
    return { values, set: (value: string) => values.push(value) }
  }

  test("🔴 a REFUSED write is put back, and the caller is told", async () => {
    const { values, set } = recorder()
    let reported: unknown
    const outcome = await applyOptimistic({
      set,
      previous: "ask",
      next: "bypass",
      write: Promise.reject(new Error("kernel refused")),
      onReverted: (error) => (reported = error),
    })
    expect(outcome.reverted).toBe(true)
    expect(values).toEqual(["bypass", "ask"])
    expect(String(reported)).toContain("kernel refused")
  })

  test("an ACCEPTED write is applied once and left alone", async () => {
    const { values, set } = recorder()
    let reported = false
    const outcome = await applyOptimistic({
      set,
      previous: "ask",
      next: "bypass",
      write: Promise.resolve(),
      onReverted: () => (reported = true),
    })
    expect(outcome.reverted).toBe(false)
    expect(values).toEqual(["bypass"])
    expect(reported).toBe(false)
  })

  test("the value is applied BEFORE the write settles", async () => {
    const { values, set } = recorder()
    let release: () => void = () => {}
    const write = new Promise<void>((resolve) => (release = resolve))
    const pending = applyOptimistic({ set, previous: "off", next: "on", write, onReverted: () => {} })
    expect(values).toEqual(["on"])
    release()
    await pending
  })
})
