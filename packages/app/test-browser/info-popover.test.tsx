import { afterEach, expect, test } from "bun:test"
import { render } from "solid-js/web"
import { InfoPopoverV2 } from "@novaclaw/ui/v2/info-popover-v2"


let dispose: (() => void) | undefined
const originalMatchMedia = globalThis.window?.matchMedia
afterEach(() => {
  dispose?.()
  document.body.innerHTML = ""
  if (originalMatchMedia === undefined) delete (globalThis.window as { matchMedia?: unknown }).matchMedia
  else globalThis.window!.matchMedia = originalMatchMedia
})

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const setHoverCapable = (value: boolean) => {
  globalThis.window!.matchMedia = ((query: string) => ({
    matches: value && query === "(hover: hover)",
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as never
}

const mount = () => {
  const host = document.createElement("div")
  document.body.append(host)
  dispose = render(() => <InfoPopoverV2 label="Model class">Fast is for labeling and searching.</InfoPopoverV2>, host)
}

const trigger = () => document.querySelector<HTMLElement>('[data-component="info-popover-v2-trigger"]')!
const open = () => trigger().getAttribute("aria-expanded") === "true"
const content = () => document.querySelector<HTMLElement>('[data-component="info-popover-v2"]')
const pointer = (type: string, node: Element, pointerType = "mouse") =>
  node.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType }))
const tap = async () => {
  pointer("pointerenter", trigger(), "touch")
  pointer("pointerdown", trigger(), "touch")
  pointer("pointerup", trigger(), "touch")
  trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }))
  await settle()
}

test("the trigger is a real button carrying the field's accessible name", () => {
  setHoverCapable(false)
  mount()
  expect(trigger().tagName).toBe("BUTTON")
  expect(trigger().getAttribute("aria-label")).toBe("Model class")
  expect(trigger().textContent).toBe("?")
})

test("a TAP opens it on a device that cannot hover, and a second tap closes it", async () => {
  setHoverCapable(false)
  mount()
  await tap()
  expect(open()).toBe(true)
  expect(content()?.textContent).toContain("Fast is for labeling and searching.")
  await tap()
  expect(open()).toBe(false)
})

test("hover opens it on a pointer device and leaving closes it", async () => {
  setHoverCapable(true)
  mount()
  pointer("pointerenter", trigger())
  await settle()
  expect(open()).toBe(true)
  pointer("pointerleave", trigger())
  await settle()
  expect(open()).toBe(false)
})

test("a mouse click does not close the panel the pointer is still resting on", async () => {
  setHoverCapable(true)
  mount()
  pointer("pointerenter", trigger())
  await settle()
  trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }))
  await settle()
  expect(open()).toBe(true)
})
