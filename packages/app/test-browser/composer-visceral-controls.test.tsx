import { afterEach, describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { render } from "solid-js/web"
import { EmojiPalette } from "@novaclaw/core/visceral/emoji"
import { Touch } from "@novaclaw/core/visceral/touch"
import {
  BUBBLE_FAST_FADE_MS,
  BUBBLE_SLOW_FADE_MS,
  ComposerEmojiPicker,
  ComposerTouchPalette,
  MAX_BUBBLES,
  TouchBubbles,
  bubbleHoldMs,
  createTouchBubbles,
  palettePlacement,
} from "@/components/composer/visceral-controls"
import { LanguageContext } from "@/context/language"
import { dict as en } from "@/i18n/en"

const LANGUAGE = {
  t: (key: string, params?: Record<string, string | number | boolean>) => {
    const value = (en as Record<string, string>)[key] ?? key
    return params === undefined
      ? value
      : Object.entries(params).reduce((text, [name, sub]) => text.replaceAll("{{" + name + "}}", String(sub)), value)
  },
  locale: () => "en",
}

let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  document.body.innerHTML = ""
})

const mount = (view: () => unknown) => {
  const host = document.createElement("div")
  document.body.append(host)
  dispose = render(
    () => <LanguageContext.Provider value={LANGUAGE as never}>{view() as never}</LanguageContext.Provider>,
    host,
  )
  return host
}

const press = (element: Element | null | undefined) => {
  if (!element) throw new Error("nothing to press")
  ;(element as HTMLElement).click()
}

const pointerDownOn = (target: EventTarget) => target.dispatchEvent(new Event("pointerdown", { bubbles: true }))

describe("the composer's emoji picker", () => {
  test("opens on its button, offers the whole palette, and writes the picked emoji without closing", () => {
    const picked: string[] = []
    const host = mount(() => <ComposerEmojiPicker onPick={(emoji) => picked.push(emoji)} />)
    expect(document.body.querySelector('[data-slot="emoji-palette"]')).toBeNull()

    press(document.body.querySelector('[data-action="prompt-emoji"]'))
    const palette = document.body.querySelector('[data-slot="emoji-palette"]')
    expect(palette).not.toBeNull()
    expect(host.contains(palette)).toBe(false)
    const offered = [...document.body.querySelectorAll('[data-action="prompt-emoji-pick"]')].map((cell) =>
      cell.getAttribute("data-emoji"),
    )
    for (const emoji of EmojiPalette.ALL) expect(offered).toContain(emoji)
    expect(document.body.querySelectorAll('[data-action="prompt-emoji-group"]')).toHaveLength(
      EmojiPalette.GROUPS.length,
    )

    press(document.body.querySelector('[data-emoji="❤️"]'))
    press(document.body.querySelector('[data-emoji="😂"]'))
    expect(picked).toEqual(["❤️", "😂"])
    expect(document.body.querySelector('[data-slot="emoji-palette"]')).not.toBeNull()
  })

  test("closes on a click outside, on Escape, and on its own button", () => {
    const host = mount(() => <ComposerEmojiPicker onPick={() => undefined} />)
    const button = document.body.querySelector('[data-action="prompt-emoji"]')
    const open = () => document.body.querySelector('[data-slot="emoji-palette"]') !== null

    press(button)
    pointerDownOn(document.body.querySelector('[data-slot="emoji-palette"]')!)
    expect(open()).toBe(true)
    pointerDownOn(document.body)
    expect(open()).toBe(false)

    press(button)
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    expect(open()).toBe(false)

    press(button)
    expect(open()).toBe(true)
    press(button)
    expect(open()).toBe(false)
  })

  test("every palette emoji is one the reaction rules accept, with no duplicates in a group", async () => {
    const { Reaction } = await import("@novaclaw/core/reaction")
    for (const emoji of [...EmojiPalette.ALL, ...EmojiPalette.FREQUENT]) expect(Reaction.isEmoji(emoji)).toBe(true)
    for (const group of EmojiPalette.GROUPS) expect(new Set(group.emojis).size).toBe(group.emojis.length)
  })
})

describe("where a composer palette opens", () => {
  test("above its button, never past the top of the window, held clear of the left edge", () => {
    const placed = palettePlacement({ top: 700, left: 3 }, 800)
    expect(placed.bottom).toBe("108px")
    expect(placed["max-height"]).toBe("684px")
    expect(String(placed.left)).toStartWith("max(8px, min(3px,")
    expect(palettePlacement({ top: 4, left: 100 }, 800)["max-height"]).toBe("0px")
  })

  test("the touch palette is portalled out of the composer that would clip it", () => {
    const host = mount(() => <ComposerTouchPalette onTouch={() => undefined} />)
    press(document.body.querySelector('[data-action="prompt-touch"]'))
    const palette = document.body.querySelector('[data-slot="touch-palette"]')
    expect(palette).not.toBeNull()
    expect(host.contains(palette)).toBe(false)
  })
})

describe("the composer's touch palette", () => {
  test("offers every touch, sends the pick with the chosen intensity, and closes", () => {
    const sent: string[] = []
    const host = mount(() => (
      <ComposerTouchPalette onTouch={(touch, intensity) => sent.push(`${touch.id}:${intensity}`)} />
    ))
    press(document.body.querySelector('[data-action="prompt-touch"]'))
    const offered = [...document.body.querySelectorAll('[data-action="prompt-touch-pick"]')].map((cell) =>
      cell.getAttribute("data-touch"),
    )
    expect(offered).toEqual(Touch.PALETTE.map((kind) => kind.id))

    const slider = document.body.querySelector('[data-action="prompt-touch-intensity"]') as HTMLInputElement
    const level = () => document.body.querySelector('[data-slot="touch-level"]')?.textContent
    expect([slider.min, slider.max, slider.step]).toEqual(["0.1", "1", "0.1"])
    expect(level()).toBe("Gently")
    slider.value = "0.8"
    slider.dispatchEvent(new Event("input", { bubbles: true }))
    expect(level()).toBe("Fervently")
    press(document.body.querySelector('[data-touch="kiss_cheek"]'))
    expect(sent).toEqual(["kiss_cheek:0.8"])
    expect(document.body.querySelector('[data-slot="touch-palette"]')).toBeNull()
  })

  test("closes on a click outside and on its own button without sending anything", () => {
    const sent: string[] = []
    const host = mount(() => <ComposerTouchPalette onTouch={(touch) => sent.push(touch.id)} />)
    const button = document.body.querySelector('[data-action="prompt-touch"]')
    press(button)
    pointerDownOn(document.body)
    expect(document.body.querySelector('[data-slot="touch-palette"]')).toBeNull()
    press(button)
    press(button)
    expect(document.body.querySelector('[data-slot="touch-palette"]')).toBeNull()
    expect(sent).toEqual([])
  })
})

describe("the touch bubble above the composer", () => {
  const clock = () => {
    const due: { at: number; run: () => void }[] = []
    let now = 0
    return {
      schedule: (run: () => void, ms: number) => void due.push({ at: now + ms, run }),
      advance: (ms: number) => {
        now += ms
        for (const timer of due.filter((entry) => entry.at <= now).sort((left, right) => left.at - right.at)) {
          due.splice(due.indexOf(timer), 1)
          timer.run()
        }
      },
    }
  }

  test("a touch pops up, holds longer the stronger it is, fades slowly and leaves", () => {
    createRoot((release) => {
      const time = clock()
      const bubbles = createTouchBubbles(time.schedule)
      bubbles.show("hug", 0.5)
      expect(bubbles.bubbles().map((bubble) => [bubble.touch.id, bubble.fading])).toEqual([["hug", "no"]])
      time.advance(bubbleHoldMs(0.5) - 1)
      expect(bubbles.bubbles()[0]?.fading).toBe("no")
      time.advance(1)
      expect(bubbles.bubbles()[0]?.fading).toBe("slow")
      time.advance(BUBBLE_SLOW_FADE_MS)
      expect(bubbles.bubbles()).toEqual([])
      expect(bubbleHoldMs(1)).toBeGreaterThan(bubbleHoldMs(0.1))
      release()
    })
  })

  test("a new touch pushes the older one up and out quickly, and an unknown touch shows nothing", () => {
    createRoot((release) => {
      const time = clock()
      const bubbles = createTouchBubbles(time.schedule)
      bubbles.show("hold_hand", 0.3)
      bubbles.show("kiss_cheek", 0.9)
      expect(bubbles.bubbles().map((bubble) => [bubble.touch.id, bubble.fading])).toEqual([
        ["hold_hand", "fast"],
        ["kiss_cheek", "no"],
      ])
      time.advance(BUBBLE_FAST_FADE_MS)
      expect(bubbles.bubbles().map((bubble) => bubble.touch.id)).toEqual(["kiss_cheek"])
      bubbles.show("slap", 0.5)
      expect(bubbles.bubbles().map((bubble) => bubble.touch.id)).toEqual(["kiss_cheek"])
      for (let index = 0; index < MAX_BUBBLES + 3; index++) bubbles.show("poke", 0.2)
      expect(bubbles.bubbles().length).toBeLessThanOrEqual(MAX_BUBBLES)
      release()
    })
  })

  test("it renders who did what, flashier the stronger the touch", () => {
    const kiss = Touch.named("kiss_lips")!
    const wave = Touch.named("wave")!
    const host = mount(() => (
      <TouchBubbles
        name="Asha"
        bubbles={[
          { id: 1, touch: wave, intensity: 0.1, fading: "fast" },
          { id: 2, touch: kiss, intensity: 0.9, fading: "no" },
        ]}
      />
    ))
    const shown = [...document.body.querySelectorAll('[data-slot="touch-bubble"]')] as HTMLElement[]
    expect(shown.map((bubble) => bubble.textContent?.replace(/\s+/g, " ").trim())).toEqual([
      "👋Asha waves at you delicately",
      "💋Asha kisses you on the lips intensely",
    ])
    expect(shown.map((bubble) => bubble.getAttribute("data-level"))).toEqual(["delicately", "intensely"])
    expect(shown[0]!.style.opacity).toBe("0")
    expect(shown[1]!.style.opacity).toBe("1")
    const glow = (bubble: HTMLElement) => Number(/0 0 (\d+)px/.exec(bubble.style.boxShadow)?.[1])
    expect(glow(shown[1]!)).toBeGreaterThan(glow(shown[0]!))
    const count = (bubble: HTMLElement, part: string) => bubble.querySelectorAll(`.nc-touch-${part}`).length
    expect(count(shown[1]!, "ring")).toBeGreaterThan(count(shown[0]!, "ring"))
    expect(count(shown[1]!, "spark")).toBeGreaterThan(count(shown[0]!, "spark"))
    expect(shown[1]!.style.animation).toContain("backwards")
  })
})
