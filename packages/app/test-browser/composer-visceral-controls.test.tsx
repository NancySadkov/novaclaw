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
  MANNER_STRENGTH,
  MAX_BUBBLES,
  TouchBubbles,
  WIDE_PANEL_WIDTH,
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

  test("search narrows the palette to matching emoji, Enter writes the best one, and clearing brings all back", () => {
    const picked: string[] = []
    mount(() => <ComposerEmojiPicker onPick={(emoji) => picked.push(emoji)} />)
    press(document.body.querySelector('[data-action="prompt-emoji"]'))
    const search = document.body.querySelector('[data-action="prompt-emoji-search"]') as HTMLInputElement
    const offered = () =>
      [...document.body.querySelectorAll('[data-action="prompt-emoji-pick"]')].map((cell) => cell.getAttribute("data-emoji"))
    const type = (text: string) => {
      search.value = text
      search.dispatchEvent(new Event("input", { bubbles: true }))
    }

    type("wizard")
    expect(offered()[0]).toBe("🧙")
    expect(offered()).toContain("🪄")
    expect(offered().length).toBeLessThan(10)
    expect(document.body.querySelector('[data-emoji="🧙"]')?.getAttribute("title")).toBe("mage")
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    expect(picked).toEqual(["🧙"])

    type("chess")
    expect(offered()).toEqual(["♟️"])

    type("qqzzx")
    expect(offered()).toEqual([])
    expect(document.body.querySelector('[data-slot="emoji-none"]')?.textContent).toContain("qqzzx")

    type("")
    expect(offered().length).toBeGreaterThan(EmojiPalette.ALL.length)
  })

  test("the emoji panel is wide on a desktop and never wider than a phone screen", () => {
    expect(palettePlacement({ top: 700, left: 3 }, 800, WIDE_PANEL_WIDTH).width).toBe("min(30rem, 100vw - 1rem)")
    expect(String(palettePlacement({ top: 700, left: 3 }, 800, WIDE_PANEL_WIDTH).left)).toContain(
      "100vw - min(30rem, 100vw - 1rem)",
    )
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
  test("offers every touch, sends the pick in the manner chosen from five buttons, and closes", () => {
    const sent: string[] = []
    const host = mount(() => (
      <ComposerTouchPalette onTouch={(touch, manner) => sent.push(`${touch.id}:${manner}`)} />
    ))
    press(document.body.querySelector('[data-action="prompt-touch"]'))
    const offered = [...document.body.querySelectorAll('[data-action="prompt-touch-pick"]')].map((cell) =>
      cell.getAttribute("data-touch"),
    )
    expect(offered).toEqual(Touch.PALETTE.map((kind) => kind.id))

    const manners = [...document.body.querySelectorAll('[data-action="prompt-touch-manner"]')] as HTMLElement[]
    expect(manners.map((button) => button.textContent)).toEqual(["Gently", "Casually", "Sensually", "Intensely", "Roughly"])
    const chosen = () => manners.filter((button) => button.getAttribute("aria-checked") === "true").map((button) => button.dataset.manner)
    expect(chosen()).toEqual(["gently"])
    expect(document.body.querySelector('input[type="range"]')).toBeNull()
    press(document.body.querySelector('[data-manner="intensely"]'))
    expect(chosen()).toEqual(["intensely"])
    press(document.body.querySelector('[data-touch="kiss_cheek"]'))
    expect(sent).toEqual(["kiss_cheek:intensely"])
    expect(document.body.querySelector('[data-slot="touch-palette"]')).toBeNull()
  })

  test("search keeps only the touches that match, and Enter gives the first one", () => {
    const sent: string[] = []
    mount(() => <ComposerTouchPalette onTouch={(touch) => sent.push(touch.id)} />)
    press(document.body.querySelector('[data-action="prompt-touch"]'))
    const search = document.body.querySelector('[data-action="prompt-touch-search"]') as HTMLInputElement
    const offered = () =>
      [...document.body.querySelectorAll('[data-action="prompt-touch-pick"]')].map((cell) => cell.getAttribute("data-touch"))
    const type = (text: string) => {
      search.value = text
      search.dispatchEvent(new Event("input", { bubbles: true }))
    }
    type("kiss")
    expect(offered().length).toBeGreaterThan(0)
    expect(offered().every((id) => id?.includes("kiss"))).toBe(true)
    type("qqzzx")
    expect(offered()).toEqual([])
    expect(document.body.querySelector('[data-slot="touch-none"]')).not.toBeNull()
    type("wave")
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    expect(sent).toEqual(["wave"])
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

  const touched = (id: string, manner: string) => {
    const kind = Touch.named(id)
    return kind === undefined ? { touch: id, manner } : { touch: id, emoji: kind.emoji, label: kind.label, given: kind.given, manner }
  }

  test("a custom touch the agent gives pops up with its own emoji and words, and a picture when it has one", () => {
    createRoot((release) => {
      const time = clock()
      const bubbles = createTouchBubbles(time.schedule)
      bubbles.show({ touch: "nuzzle_neck", emoji: "🫦", label: "Nuzzle neck", given: "nuzzles your neck", manner: "sensually" })
      expect(bubbles.bubbles().map((bubble) => [bubble.touch.id, bubble.touch.emoji, Touch.givenAs(bubble.touch, bubble.manner)])).toEqual([
        ["nuzzle_neck", "🫦", "nuzzles your neck sensually"],
      ])
      bubbles.show({ touch: "pictured", emoji: "", image: "data:image/png;base64,AA==", label: "Pictured", given: "shows you", manner: "gently" })
      expect(bubbles.bubbles().at(-1)?.touch.image).toBe("data:image/png;base64,AA==")
      release()
    })
  })

  test("a touch pops up, holds longer the stronger it is, fades slowly and leaves", () => {
    createRoot((release) => {
      const time = clock()
      const bubbles = createTouchBubbles(time.schedule)
      bubbles.show(touched("hug", "sensually"))
      expect(bubbles.bubbles().map((bubble) => [bubble.touch.id, bubble.manner, bubble.fading])).toEqual([["hug", "sensually", "no"]])
      time.advance(bubbleHoldMs(MANNER_STRENGTH.sensually) - 1)
      expect(bubbles.bubbles()[0]?.fading).toBe("no")
      time.advance(1)
      expect(bubbles.bubbles()[0]?.fading).toBe("slow")
      time.advance(BUBBLE_SLOW_FADE_MS)
      expect(bubbles.bubbles()).toEqual([])
      expect(bubbleHoldMs(MANNER_STRENGTH.roughly)).toBeGreaterThan(bubbleHoldMs(MANNER_STRENGTH.gently))
      bubbles.show(touched("wave", "0.7"))
      expect(bubbles.bubbles().at(-1)?.manner, "a touch without a known manner shows in its usual one").toBe("casually")
      release()
    })
  })

  test("a new touch pushes the older one up and out quickly, and an unknown touch shows nothing", () => {
    createRoot((release) => {
      const time = clock()
      const bubbles = createTouchBubbles(time.schedule)
      bubbles.show(touched("hold_hand", "gently"))
      bubbles.show(touched("kiss_cheek", "intensely"))
      expect(bubbles.bubbles().map((bubble) => [bubble.touch.id, bubble.fading])).toEqual([
        ["hold_hand", "fast"],
        ["kiss_cheek", "no"],
      ])
      time.advance(BUBBLE_FAST_FADE_MS)
      expect(bubbles.bubbles().map((bubble) => bubble.touch.id)).toEqual(["kiss_cheek"])
      bubbles.show(touched("slap", "roughly"))
      expect(bubbles.bubbles().map((bubble) => bubble.touch.id)).toEqual(["kiss_cheek"])
      for (let index = 0; index < MAX_BUBBLES + 3; index++) bubbles.show(touched("poke", "casually"))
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
          { id: 1, touch: wave, manner: "gently", strength: MANNER_STRENGTH.gently, fading: "fast" },
          { id: 2, touch: kiss, manner: "roughly", strength: MANNER_STRENGTH.roughly, fading: "no" },
        ]}
      />
    ))
    const shown = [...document.body.querySelectorAll('[data-slot="touch-bubble"]')] as HTMLElement[]
    expect(shown.map((bubble) => bubble.textContent?.replace(/\s+/g, " ").trim())).toEqual([
      "👋Asha waves at you gently",
      "💋Asha kisses you on the lips roughly",
    ])
    expect(shown.map((bubble) => bubble.getAttribute("data-manner"))).toEqual(["gently", "roughly"])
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
