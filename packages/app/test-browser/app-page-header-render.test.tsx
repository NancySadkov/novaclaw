import { afterEach, describe, expect, test } from "bun:test"
import { render } from "solid-js/web"
import type { JSX } from "solid-js"
import { AppPageHeader } from "@/components/app-page"


let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  dispose = undefined
  document.body.innerHTML = ""
})

function mount(node: () => JSX.Element) {  const host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(node as never, host)
  return host.querySelector("[data-component='app-page-header']") as HTMLElement
}

const ROOT = "flex items-center gap-3 border-b border-v2-border-border-base px-4 py-2.5"
const ROOT_DENSE = "flex items-center gap-2 border-b border-v2-border-border-base px-4 py-3"

const classesOf = (element: Element | null) => [...(element?.classList ?? [])].toSorted().join(" ")
const expected = (value: string) => value.split(" ").toSorted().join(" ")

describe("the standard header emits what the six identical copies emitted", () => {
  test("root, glyph size, title size and the truncating hint", () => {
    const header = mount(() => (
      <AppPageHeader glyph="trash" title="Trash" hint="Deleted things live here for a while." />
    ))
    expect(classesOf(header)).toBe(expected(ROOT))

    const spans = header.querySelectorAll("span")
    const title = [...spans].find((span) => span.textContent === "Trash")
    expect(classesOf(title!)).toBe(expected("text-[15px] font-semibold"))

    const hint = [...spans].find((span) => span.textContent?.startsWith("Deleted"))
    expect(classesOf(hint!)).toBe(expected("min-w-0 flex-1 truncate text-xs text-v2-text-text-faint"))
  })

  test("trailing controls come after the hint, so the hint's flex-1 pushes them right", () => {
    const header = mount(() => (
      <AppPageHeader glyph="trash" title="Trash" hint="a hint">
        <button type="button">Refresh</button>
      </AppPageHeader>
    ))
    const children = [...header.children]
    const hintIndex = children.findIndex((child) => child.textContent === "a hint")
    const buttonIndex = children.findIndex((child) => child.tagName === "BUTTON")
    expect(hintIndex).toBeGreaterThan(-1)
    expect(buttonIndex).toBeGreaterThan(hintIndex)
  })

  test("🔴 NO hint renders NO element — files.tsx's buttons must stay next to the title", () => {
    const header = mount(() => (
      <AppPageHeader glyph="files" title="Files">
        <button type="button">Up</button>
      </AppPageHeader>
    ))
    const children = [...header.children]
    const buttonIndex = children.findIndex((child) => child.tagName === "BUTTON")
    const titleIndex = children.findIndex((child) => child.textContent === "Files")
    expect(buttonIndex).toBe(titleIndex + 1)
    expect(header.querySelector(".flex-1")).toBeNull()
  })

  test("no glyph renders no glyph", () => {
    const header = mount(() => <AppPageHeader title="Bare" />)
    expect(header.textContent).toBe("Bare")
  })
})

describe("dense reproduces the debug/registry variant exactly rather than normalising it", () => {
  test("root, 14px title and the non-flexing 12px hint", () => {
    const header = mount(() => <AppPageHeader dense glyph="debug" title="Debug" hint="diagnostics and recovery" />)
    expect(classesOf(header)).toBe(expected(ROOT_DENSE))

    const spans = [...header.querySelectorAll("span")]
    const title = spans.find((span) => span.textContent === "Debug")
    expect(classesOf(title!)).toBe(expected("text-[14px] font-semibold text-v2-text-text-base"))

    const hint = spans.find((span) => span.textContent === "diagnostics and recovery")
    expect(classesOf(hint!)).toBe(expected("text-[12px] text-v2-text-text-faint"))
    expect(hint!.classList.contains("flex-1")).toBe(false)
    expect(hint!.classList.contains("truncate")).toBe(false)
  })

  test("the two variants really are different — otherwise every assertion above is one assertion", () => {
    expect(ROOT).not.toBe(ROOT_DENSE)
    const plain = mount(() => <AppPageHeader title="x" hint="y" />)
    const plainClasses = classesOf(plain)
    dispose?.()
    document.body.innerHTML = ""
    const dense = mount(() => <AppPageHeader dense title="x" hint="y" />)
    expect(classesOf(dense)).not.toBe(plainClasses)
  })
})
