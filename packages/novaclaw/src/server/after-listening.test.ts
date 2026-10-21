import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { AfterListening } from "./after-listening"


describe("AfterListening", () => {
  test("holds an effect until the gate opens", async () => {
    AfterListening.reset()
    let ran = false
    const held = Effect.runPromise(
      AfterListening.after(
        Effect.sync(() => {
          ran = true
        }),
      ),
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ran).toBe(false)
    AfterListening.open()
    await held
    expect(ran).toBe(true)
  })

  test("an already-open gate runs the effect immediately", async () => {
    AfterListening.reset()
    AfterListening.open()
    let ran = false
    await Effect.runPromise(
      AfterListening.after(
        Effect.sync(() => {
          ran = true
        }),
      ),
    )
    expect(ran).toBe(true)
  })

  test("holds every waiter, and a repeated open releases each once", async () => {
    AfterListening.reset()
    let started = 0
    const held = [1, 2].map(() =>
      Effect.runPromise(
        AfterListening.after(
          Effect.sync(() => {
            started += 1
          }),
        ),
      ),
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(started).toBe(0)
    AfterListening.open()
    AfterListening.open()
    await Promise.all(held)
    expect(started).toBe(2)
  })
})
