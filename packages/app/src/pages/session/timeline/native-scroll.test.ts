import { expect, test } from "bun:test"
import { createBottomPinController, isAtBottom, keyboardUnpins, navigationTargetIndex, nextPinned } from "./native-scroll"

function fakeScroller(geometry: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
  const element = document.createElement("div")
  const clamp = () => {
    const max = Math.max(0, geometry.scrollHeight - geometry.clientHeight)
    geometry.scrollTop = Math.min(Math.max(0, geometry.scrollTop), max)
  }
  for (const key of ["scrollHeight", "clientHeight"] as const) {
    Object.defineProperty(element, key, {
      configurable: true,
      get: () => geometry[key],
      set: (value: number) => {
        geometry[key] = value
        clamp()
      },
    })
  }
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => geometry.scrollTop,
    set: (value: number) => {
      geometry.scrollTop = value
      clamp()
    },
  })
  return { element, geometry }
}

const nextFrames = async (count: number) => {
  for (let index = 0; index < count; index++) await new Promise((resolve) => requestAnimationFrame(resolve))
}

const until = async (condition: () => boolean, frames = 30) => {
  for (let index = 0; index < frames && !condition(); index++)
    await new Promise((resolve) => requestAnimationFrame(resolve))
}

test("a DOM-owned move that leaves the view off the bottom cannot revoke the pin", async () => {
  const { element: scroller, geometry } = fakeScroller({ scrollHeight: 6628, clientHeight: 500, scrollTop: 6128 })
  const content = document.createElement("div")
  let pinned = true
  const controller = createBottomPinController({
    scroller,
    content,
    pinned: () => pinned,
    setPinned: (value) => (pinned = value),
  })
  await nextFrames(2)

  geometry.scrollHeight = 7000
  scroller.dispatchEvent(new Event("scroll"))

  expect(pinned).toBe(true)
  expect(scroller.scrollTop).toBe(6500)
  scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }))
  expect(pinned).toBe(false)
  controller.dispose()
})

test("a shrinking viewport cannot leave a pinned view off the bottom", async () => {
  const observed: { target: Element; deliver: () => void }[] = []
  const Original = globalThis.ResizeObserver
  class Recording {
    constructor(private callback: () => void) {}
    observe(target: Element) {
      observed.push({ target, deliver: () => this.callback() })
    }
    unobserve() {}
    disconnect() {}
  }
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = Recording

  try {
    const { element: scroller, geometry } = fakeScroller({ scrollHeight: 6628, clientHeight: 500, scrollTop: 6128 })
    const content = document.createElement("div")
    let pinned = true
    const controller = createBottomPinController({
      scroller,
      content,
      pinned: () => pinned,
      setPinned: (value) => (pinned = value),
    })
    await nextFrames(2)
    expect(scroller.scrollTop).toBe(6128)

    geometry.clientHeight = 390
    expect(scroller.scrollTop).toBe(6128)

    const notification = observed.find((entry) => entry.target === scroller)
    expect(notification).toBeDefined()
    notification!.deliver()
    expect(scroller.scrollTop).toBe(6238)
    expect(pinned).toBe(true)

    pinned = false
    notification!.deliver()
    expect(scroller.scrollTop).toBe(6238)
    controller.dispose()
  } finally {
    ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = Original
  }
})

test("the view is back at the bottom once the rows return", async () => {
  const { element: scroller, geometry } = fakeScroller({ scrollHeight: 6628, clientHeight: 500, scrollTop: 6128 })
  const content = document.createElement("div")
  let pinned = true
  const controller = createBottomPinController({
    scroller,
    content,
    pinned: () => pinned,
    setPinned: (value) => (pinned = value),
  })
  await nextFrames(2)
  expect(scroller.scrollTop).toBe(6128)

  content.appendChild(document.createElement("div"))
  geometry.scrollHeight = 500
  scroller.dispatchEvent(new Event("scroll"))
  geometry.scrollHeight = 6628
  content.appendChild(document.createElement("div"))

  expect(scroller.scrollTop).toBe(0)
  await until(() => scroller.scrollTop === 6128)
  expect(scroller.scrollTop).toBe(6128)
  controller.dispose()
})

test("reattaching the session subtree cannot reset a pinned timeline to the top", async () => {
  const { element: scroller, geometry } = fakeScroller({ scrollHeight: 6628, clientHeight: 500, scrollTop: 6128 })
  const content = document.createElement("div")
  const route = document.createElement("div")
  const main = document.createElement("main")
  scroller.append(content)
  route.append(scroller)
  main.append(route)
  document.body.append(main)
  let pinned = true
  const controller = createBottomPinController({
    scroller,
    content,
    pinned: () => pinned,
    setPinned: (value) => (pinned = value),
  })
  await nextFrames(2)

  route.remove()
  geometry.scrollTop = 0
  main.append(route)
  expect(scroller.scrollTop).toBe(0)
  await nextFrames(1)
  expect(scroller.scrollTop).toBe(6128)

  controller.dispose()
  main.remove()
})

test("isAtBottom is true at the exact bottom", () => {
  expect(isAtBottom({ scrollHeight: 1000, scrollTop: 400, clientHeight: 600 })).toBe(true)
})

test("isAtBottom is true within the threshold", () => {
  expect(isAtBottom({ scrollHeight: 1000, scrollTop: 340, clientHeight: 600 }, 80)).toBe(true)
})

test("isAtBottom is false past the threshold", () => {
  expect(isAtBottom({ scrollHeight: 1000, scrollTop: 200, clientHeight: 600 }, 80)).toBe(false)
})

test("nextPinned pins when scrolled to the bottom", () => {
  expect(nextPinned(false, { scrollHeight: 1000, scrollTop: 400, clientHeight: 600 })).toBe(true)
})

test("a near-bottom move toward history cannot undo explicit user unpinning", () => {
  expect(nextPinned(false, { scrollHeight: 1000, scrollTop: 360, clientHeight: 600 })).toBe(false)
  expect(nextPinned(false, { scrollHeight: 1000, scrollTop: 360, clientHeight: 600 })).toBe(false)
})

test("a delayed browser viewport move cannot revoke user intent", () => {
  expect(nextPinned(true, { scrollHeight: 1000, scrollTop: 399, clientHeight: 600 })).toBe(true)
  expect(nextPinned(true, { scrollHeight: 1000, scrollTop: 0, clientHeight: 600 })).toBe(true)
})

test("geometry alone cannot impersonate a scrollbar gesture", () => {
  expect(nextPinned(true, { scrollHeight: 1000, scrollTop: 200, clientHeight: 600 })).toBe(true)
})

test("nextPinned keeps the current pin on a zero-height (headless) layout", () => {
  expect(nextPinned(true, { scrollHeight: 166332, scrollTop: 0, clientHeight: 0 })).toBe(true)
  expect(nextPinned(false, { scrollHeight: 166332, scrollTop: 0, clientHeight: 0 })).toBe(false)
})

test("only history-directed keys explicitly unpin", () => {
  expect(keyboardUnpins("ArrowUp")).toBe(true)
  expect(keyboardUnpins("PageUp")).toBe(true)
  expect(keyboardUnpins("Home")).toBe(true)
  expect(keyboardUnpins("ArrowDown")).toBe(false)
  expect(keyboardUnpins("End")).toBe(false)
})

test("message navigation treats the position after the final row as the latest boundary", () => {
  expect(navigationTargetIndex(3, 3, -1)).toBe(2)
  expect(navigationTargetIndex(2, 3, 1)).toBe(3)
  expect(navigationTargetIndex(0, 3, -1)).toBeUndefined()
})
