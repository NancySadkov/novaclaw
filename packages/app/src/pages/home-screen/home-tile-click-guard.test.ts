import { describe, expect, test } from "bun:test"
import { createHomeTileClickGuard } from "./home-tile-click-guard"


describe("createHomeTileClickGuard", () => {
  test("suppresses a trailing launcher click after a drag", () => {
    const guard = createHomeTileClickGuard()
    guard.begin({ pointerID: 7, x: 10, y: 10 })
    guard.move({ pointerID: 7, x: 25, y: 10 })

    expect(guard.shouldSuppress()).toBe(true)
  })

  test("does not suppress a click after a tap or another pointer moves", () => {
    const guard = createHomeTileClickGuard()
    guard.begin({ pointerID: 7, x: 10, y: 10 })
    guard.move({ pointerID: 8, x: 50, y: 50 })
    guard.move({ pointerID: 7, x: 18, y: 10 })

    expect(guard.shouldSuppress()).toBe(false)
  })

  test("keeps the trailing click guarded until the caller clears it", () => {
    const guard = createHomeTileClickGuard()
    guard.begin({ pointerID: 7, x: 10, y: 10 })
    guard.move({ pointerID: 7, x: 25, y: 10 })

    expect(guard.end(7)).toBe(true)
    expect(guard.shouldSuppress()).toBe(true)
    guard.clear()
    expect(guard.shouldSuppress()).toBe(false)
  })

  test("ignores an end from a pointer that never owned the gesture", () => {
    const guard = createHomeTileClickGuard()
    guard.begin({ pointerID: 7, x: 10, y: 10 })
    guard.move({ pointerID: 7, x: 25, y: 10 })

    expect(guard.end(8)).toBe(false)
    expect(guard.shouldSuppress()).toBe(true)
    expect(guard.end(7)).toBe(true)
  })

  test("movement before any gesture begins cannot arm the guard", () => {
    const guard = createHomeTileClickGuard()
    guard.move({ pointerID: 7, x: 400, y: 400 })
    guard.move({ pointerID: 7, x: 10, y: 10 })

    expect(guard.shouldSuppress()).toBe(false)
  })
})

describe("clear is scoped to a pointer when one is named (H6)", () => {
  test("🔴 a SECOND pointer cannot abandon the first pointer's live gesture", () => {
    const guard = createHomeTileClickGuard()
    guard.begin({ pointerID: 1, x: 0, y: 0 })
    guard.move({ pointerID: 1, x: 100, y: 0 })
    expect(guard.shouldSuppress()).toBe(true)
    guard.clear(2)
    expect(guard.shouldSuppress()).toBe(true)
  })

  test("the OWNING pointer may still abandon its own gesture", () => {
    const guard = createHomeTileClickGuard()
    guard.begin({ pointerID: 1, x: 0, y: 0 })
    guard.move({ pointerID: 1, x: 100, y: 0 })
    guard.clear(1)
    expect(guard.shouldSuppress()).toBe(false)
  })

  test("⚠️ an unqualified clear still means 'abandon whatever is live'", () => {
    const guard = createHomeTileClickGuard()
    guard.begin({ pointerID: 1, x: 0, y: 0 })
    guard.move({ pointerID: 1, x: 100, y: 0 })
    guard.clear()
    expect(guard.shouldSuppress()).toBe(false)
  })

  test("clearing with an id when NOTHING is live still resets", () => {
    const guard = createHomeTileClickGuard()
    guard.begin({ pointerID: 1, x: 0, y: 0 })
    guard.move({ pointerID: 1, x: 100, y: 0 })
    guard.end(1)
    guard.clear(1)
    expect(guard.shouldSuppress()).toBe(false)
  })
})
