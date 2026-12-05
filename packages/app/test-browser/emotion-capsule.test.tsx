import { testPlatform } from "./lib/test-platform"
import { afterEach, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { render } from "solid-js/web"
import { EmotionCapsule, PULSE } from "@/components/emotion-capsule"
import { PlatformProvider } from "@/context/platform"
import { emotionMark } from "@/utils/reply-voice"

let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  document.body.innerHTML = ""
})

test("the avatar pulses on every expressed emotion, the same one again included, and not on first sight", () => {
  const played: unknown[] = []
  const original = HTMLElement.prototype.animate
  HTMLElement.prototype.animate = function (keyframes: unknown) {
    played.push(keyframes)
    return { cancel: () => undefined } as unknown as Animation
  } as typeof HTMLElement.prototype.animate
  try {
    const [beat, setBeat] = createSignal<string | undefined>("msg_1")
    const host = document.createElement("div")
    document.body.append(host)
    dispose = render(
      () => (
        <PlatformProvider value={testPlatform()}>
          <EmotionCapsule emotion="Happy" title="Happy" beat={beat()} />
        </PlatformProvider>
      ),
      host,
    )
    expect(played.length).toBe(0)
    setBeat("msg_2")
    setBeat("msg_3")
    expect(played).toEqual([PULSE, PULSE])
  } finally {
    HTMLElement.prototype.animate = original
  }
})

test("each expressed emotion has its own mark, so a repeated emotion still counts as new", () => {
  const messages = [
    { id: "msg_1", type: "assistant", emotion: "happy" },
    { id: "msg_2", type: "user" },
    { id: "msg_3", type: "assistant", emotion: "happy" },
    { id: "msg_4", type: "assistant" },
  ]
  expect(emotionMark(messages)).toBe("msg_3")
  expect(emotionMark(messages.slice(0, 2))).toBe("msg_1")
  expect(emotionMark([])).toBeUndefined()
})
