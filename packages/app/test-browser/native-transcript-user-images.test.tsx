import { afterEach, describe, expect, mock, test } from "bun:test"
import type { SessionMessage } from "@novaclaw/sdk/v2"
import { MarkedContext } from "@novaclaw/ui/context/marked"
import { render } from "solid-js/web"
import { applySteerProvenance } from "@novaclaw/core/session/steer-provenance"

mock.module("../../session-ui/src/components/markdown-shiki.worker.ts?worker&url", () => ({ default: "worker.js" }))
const { NativeTranscript } = await import("@novaclaw/session-ui/v2/native-transcript")
const { isShownImage } = await import("@novaclaw/session-ui/v2/user-attachments")

let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  document.body.innerHTML = ""
})

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="

const mount = (messages: SessionMessage[]) => {
  const host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(
    () => (
      <MarkedContext.Provider
        value={{ parser: { parse: async (text: string) => text }, resolveFile: () => undefined } as never}
      >
        <NativeTranscript messages={messages} status={{ type: "idle" } as never} />
      </MarkedContext.Provider>
    ),
    host,
  )
  return host
}

const user = (id: string, text: string, files: unknown[]) =>
  ({ id, type: "user", text, files, time: { created: 1 } }) as unknown as SessionMessage

describe("images the user sends are shown in the chat", () => {
  test("an attached image renders as a picture; other files stay name chips", () => {
    const host = mount([
      user("msg_user", "what is in this?", [
        { uri: PNG, mime: "image/png", name: "shot.png" },
        { uri: "data:application/pdf;base64,JVBERi0=", mime: "application/pdf", name: "spec.pdf" },
      ]),
    ])
    const images = [...host.querySelectorAll<HTMLImageElement>('[data-slot="native-user-image"] img')]
    expect(images.map((image) => image.getAttribute("src"))).toEqual([PNG])
    expect(images[0]!.getAttribute("alt")).toBe("shot.png")
    const chips = [...host.querySelectorAll('[data-slot="native-user-attachments"] [data-slot="native-chip"]')]
    expect(chips.map((chip) => chip.textContent)).toEqual(["spec.pdf"])
  })

  test("clicking a picture enlarges it, clicking again shrinks it back", () => {
    const host = mount([user("msg_user", "", [{ uri: PNG, mime: "image/png", name: "shot.png" }])])
    const button = host.querySelector<HTMLButtonElement>('[data-slot="native-user-image"]')!
    expect(button.hasAttribute("data-expanded")).toBeFalse()
    button.click()
    expect(button.hasAttribute("data-expanded")).toBeTrue()
    expect(button.getAttribute("aria-expanded")).toBe("true")
    button.click()
    expect(button.hasAttribute("data-expanded")).toBeFalse()
  })

  test("a picture that fails to load falls back to its name, never a broken image", () => {
    const host = mount([user("msg_user", "", [{ uri: PNG, mime: "image/png", name: "shot.png" }])])
    host.querySelector("img")!.dispatchEvent(new Event("error"))
    expect(host.querySelector('[data-slot="native-user-image"]')).toBeNull()
    expect(host.querySelector('[data-slot="native-chip"]')?.textContent).toBe("shot.png")
  })

  test("an image sent while the agent works (a steer) is shown too", () => {
    const host = mount([user("msg_steer", applySteerProvenance("and this one"), [{ uri: PNG, mime: "image/png", name: "steer.png" }])])
    const steer = host.querySelector('[data-slot="native-notice"][data-kind="steer"]')
    expect(steer).not.toBeNull()
    expect(steer!.querySelector('[data-slot="native-user-image"] img')?.getAttribute("src")).toBe(PNG)
  })

  test("only sources a browser can load are drawn as pictures", () => {
    expect(isShownImage({ uri: PNG, mime: "image/png" })).toBeTrue()
    expect(isShownImage({ uri: "https://example.test/a.jpg", mime: "image/jpeg" })).toBeTrue()
    expect(isShownImage({ uri: "file:///C:/shots/a.png", mime: "image/png" })).toBeFalse()
    expect(isShownImage({ uri: "C:/shots/a.png", mime: "image/png" })).toBeFalse()
    expect(isShownImage({ uri: "data:application/pdf;base64,JVBERi0=", mime: "application/pdf" })).toBeFalse()
    expect(isShownImage({ uri: "javascript:alert(1)", mime: "image/png" })).toBeFalse()
  })
})
