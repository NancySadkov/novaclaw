import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import type { Todo } from "@novaclaw/sdk/v2"
import { createSignal } from "solid-js"
import { render } from "solid-js/web"
import { LanguageContext } from "@/context/language"
import { dict as en } from "@/i18n/en"
import { SessionTodoDock } from "@/pages/session/composer/session-todo-dock"


type ResizeCallback = (entries: unknown[], observer: unknown) => void

const observed = new Map<ResizeCallback, Set<Element>>()

class ProbeResizeObserver {
  constructor(private readonly callback: ResizeCallback) {
    observed.set(callback, new Set())
  }
  observe(element: Element) {
    observed.get(this.callback)?.add(element)
  }
  unobserve(element: Element) {
    observed.get(this.callback)?.delete(element)
  }
  disconnect() {
    observed.get(this.callback)?.clear()
  }
}

const measure = (element: Element) => (element.textContent?.length ?? 0) * 4

function flushResize() {
  for (const [callback, elements] of observed) {
    const entries = [...elements].map((target) => ({
      target,
      contentRect: { width: 320, height: measure(target) },
    }))
    if (entries.length > 0) callback(entries, undefined)
  }
}

let originalScrollHeight: PropertyDescriptor | undefined
let originalResizeObserver: unknown

beforeAll(() => {
  originalScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight")
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return measure(this)
    },
  })
  originalResizeObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = ProbeResizeObserver
})

afterAll(() => {
  if (originalScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", originalScrollHeight)
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight")
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver
})

const LANGUAGE = {
  t: (key: string, params?: Record<string, string | number | boolean>) => {
    const value = (en as Record<string, string>)[key]
    if (value === undefined) return key
    return params === undefined
      ? value
      : Object.entries(params).reduce((text, [name, sub]) => text.replaceAll("{{" + name + "}}", String(sub)), value)
  },
  locale: () => "en",
}

const todos = (count: number): Todo[] =>
  Array.from({ length: count }, (_, index) => ({
    content: `Rebuild the provider catalog cache, step number ${index}`,
    status: index === 0 ? "in_progress" : "pending",
    priority: "medium",
  }))

let dispose: (() => void) | undefined
let host: HTMLDivElement | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  host?.remove()
  host = undefined
  observed.clear()
  document.body.innerHTML = ""
})

function mount(initial: Todo[]) {
  const [list, setList] = createSignal(initial)
  host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(
    () => (
      <LanguageContext.Provider value={LANGUAGE as never}>
        <SessionTodoDock
          todos={list()}
          collapsed={false}
          onToggle={() => undefined}
          collapseLabel="Collapse"
          expandLabel="Expand"
          dockProgress={1}
        />
      </LanguageContext.Provider>
    ),
    host,
  )
  flushResize()
  return setList
}

function maxHeight() {
  const dock = document.querySelector('[data-component="session-todo-dock"]')
  if (!(dock instanceof HTMLElement)) throw new Error("the dock did not render")
  return Number.parseFloat(dock.style.maxHeight)
}

const FLOOR = 78

describe("the todo dock's height follows its content", () => {
  test("it renders the todos it was given", () => {
    mount(todos(6))
    const dock = document.querySelector('[data-component="session-todo-dock"]')
    expect(dock?.textContent).toContain("step number 5")
  })

  test("CONTROL — adding todos GROWS the dock", () => {
    const setList = mount(todos(1))
    const before = maxHeight()
    expect(before).toBeGreaterThan(FLOOR)

    setList(todos(9))
    flushResize()

    const after = maxHeight()
    expect(after).toBeGreaterThan(before)
  })

  test("removing todos SHRINKS it back — the direction the high-water mark could not report", () => {
    const setList = mount(todos(9))
    const tall = maxHeight()
    expect(tall).toBeGreaterThan(FLOOR)

    setList(todos(1))
    flushResize()

    const short = maxHeight()
    expect(short).toBeLessThan(tall)
    expect(short).toBeGreaterThan(FLOOR)
  })

  test("a round trip returns to where it started", () => {
    const setList = mount(todos(2))
    const start = maxHeight()

    setList(todos(11))
    flushResize()
    const grown = maxHeight()

    setList(todos(2))
    flushResize()
    expect(grown).toBeGreaterThan(start)
    expect(maxHeight()).toBe(start)
  })

  test("an empty list still leaves the collapsed bar standing", () => {
    mount([])
    expect(maxHeight()).toBeGreaterThanOrEqual(FLOOR)
  })
})
