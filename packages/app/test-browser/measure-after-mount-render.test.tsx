import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { createSignal, Show } from "solid-js"
import { render } from "solid-js/web"
import { ScrollView } from "@novaclaw/ui/scroll-view"
import { TextStrikethrough } from "@novaclaw/ui/text-strikethrough"


const declaredHeight = (element: Element): number => {
  const own = element.getAttribute?.("data-probe-height")
  if (own !== null && own !== undefined) return Number(own)
  const child = element.firstElementChild?.getAttribute("data-probe-height")
  return child === null || child === undefined ? 0 : Number(child)
}

const VIEWPORT_HEIGHT = 100
const CONTAINER_WIDTH = 200

type MutationCallback = (records: unknown[], observer: unknown) => void

const watched = new Map<MutationCallback, Set<Node>>()

class ProbeMutationObserver {
  constructor(private readonly callback: MutationCallback) {
    watched.set(callback, new Set())
  }
  observe(target: Node) {
    watched.get(this.callback)?.add(target)
  }
  disconnect() {
    watched.delete(this.callback)
  }
  takeRecords() {
    return []
  }
}

function flushMutations() {
  for (const [callback, targets] of watched) {
    const records = [...targets].map((target) => ({ type: "childList", target }))
    if (records.length > 0) callback(records, undefined)
  }
}

const taken: { name: string; owner: object; descriptor: PropertyDescriptor | undefined }[] = []
let originalMutationObserver: unknown

function stub(owner: object, name: string, get: (this: Element) => number) {
  taken.push({ name, owner, descriptor: Object.getOwnPropertyDescriptor(owner, name) })
  Object.defineProperty(owner, name, { configurable: true, get })
}

beforeAll(() => {
  stub(Element.prototype, "scrollHeight", function (this: Element) {
    return declaredHeight(this)
  })
  stub(HTMLElement.prototype, "clientHeight", function (this: Element) {
    return this.classList.contains("scroll-view__viewport") ? VIEWPORT_HEIGHT : declaredHeight(this)
  })
  stub(Element.prototype, "scrollWidth", function (this: Element) {
    return (this.textContent?.length ?? 0) * 10
  })
  stub(HTMLElement.prototype, "offsetWidth", function () {
    return CONTAINER_WIDTH
  })
  originalMutationObserver = (globalThis as { MutationObserver?: unknown }).MutationObserver
  ;(globalThis as { MutationObserver?: unknown }).MutationObserver = ProbeMutationObserver
})

afterAll(() => {
  for (const { owner, name, descriptor } of taken.reverse()) {
    if (descriptor) Object.defineProperty(owner, name, descriptor)
    else Reflect.deleteProperty(owner, name)
  }
  taken.length = 0
  ;(globalThis as { MutationObserver?: unknown }).MutationObserver = originalMutationObserver
})

let dispose: (() => void) | undefined
let host: HTMLDivElement | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  host?.remove()
  host = undefined
  watched.clear()
  document.body.innerHTML = ""
})

function mount(component: () => unknown) {
  host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(component as never, host)
}

const settle = async () => {
  await new Promise<void>((resolve) => queueMicrotask(resolve))
  flushMutations()
  await new Promise<void>((resolve) => queueMicrotask(resolve))
}

const thumb = () => document.querySelector(".scroll-view__thumb")

describe("ScrollView follows the child it is actually showing", () => {
  test("🔴 the thumb appears when a swapped-in child is taller than the viewport", async () => {
    const [loaded, setLoaded] = createSignal(false)
    mount(() => (
      <ScrollView>
        <Show when={loaded()} fallback={<div data-probe-height="40">loading</div>}>
          <div data-probe-height="900">the file</div>
        </Show>
      </ScrollView>
    ))
    await settle()

    expect(document.querySelector(".scroll-view__viewport")?.textContent).toBe("loading")
    expect(thumb(), "a thumb for content that fits means the stand-in geometry is wrong").toBeNull()

    setLoaded(true)
    await settle()

    expect(document.querySelector(".scroll-view__viewport")?.textContent).toBe("the file")
    expect(thumb(), "the child was replaced and the thumb never re-measured").not.toBeNull()
  })

  test("a scroll event still produces the thumb — so a failure above is the missing trigger", async () => {
    const [loaded, setLoaded] = createSignal(false)
    mount(() => (
      <ScrollView>
        <Show when={loaded()} fallback={<div data-probe-height="40">loading</div>}>
          <div data-probe-height="900">the file</div>
        </Show>
      </ScrollView>
    ))
    await settle()
    setLoaded(true)
    await settle()

    const viewport = document.querySelector(".scroll-view__viewport")
    viewport?.dispatchEvent(new Event("scroll"))
    await settle()
    expect(thumb()).not.toBeNull()
  })

  test("content that fits never grows a thumb, however often it is replaced", async () => {
    const [loaded, setLoaded] = createSignal(false)
    mount(() => (
      <ScrollView>
        <Show when={loaded()} fallback={<div data-probe-height="40">loading</div>}>
          <div data-probe-height="60">the file</div>
        </Show>
      </ScrollView>
    ))
    await settle()
    setLoaded(true)
    await settle()
    expect(thumb()).toBeNull()
  })
})

function measuredTextWidth() {
  const root = document.querySelector('[data-component="text-strikethrough"]')
  const base = root?.firstElementChild
  if (!(base instanceof HTMLElement)) throw new Error("the strikethrough did not render")
  const clip = base.style.getPropertyValue("clip-path") || base.style.clipPath || base.getAttribute("style") || ""
  const match = /inset\(0 0 0 ([\d.]+)px\)/.exec(clip)
  if (!match) throw new Error(`clip-path carried no measurement: ${clip}`)
  return Number(match[1])
}

describe("TextStrikethrough re-measures when its text changes", () => {
  test("🔴 the strike length follows a rewritten string", async () => {
    const [text, setText] = createSignal("abc")
    mount(() => <TextStrikethrough active text={text()} />)
    await settle()

    expect(measuredTextWidth()).toBe(30)

    setText("abcdefghij")
    await settle()

    expect(measuredTextWidth(), "the text was rewritten and the width kept the old string's").toBe(100)
  })

  test("a shorter string moves the measurement back down", async () => {
    const [text, setText] = createSignal("abcdefghij")
    mount(() => <TextStrikethrough active text={text()} />)
    await settle()
    expect(measuredTextWidth()).toBe(100)

    setText("ab")
    await settle()
    expect(measuredTextWidth()).toBe(20)
  })
})
