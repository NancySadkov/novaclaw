import { afterEach, describe, expect, test } from "bun:test"
import { render } from "solid-js/web"
import type { Affect, Felt } from "@/components/settings-v2/emotion-stir"
import { DRAFT_HOLD_MS, EmotionalState, STATE_HELP, chatOf, feelsOf, keepDraft, sensitivityKnobs } from "@/components/settings-v2/officer-emotions"
import { LanguageContext } from "@/context/language"
import {
  MAX_HALF_LIFE,
  MIN_STRENGTH,
  NEVER_ZONE,
  ZERO_ZONE,
  halfLifeAt,
  halfLifePosition,
  halfLifeText,
  intervalText,
  strengthAt,
  strengthPosition,
  strengthText,
} from "@/components/settings-v2/felt-scale"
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
  dispose = render(() => <LanguageContext.Provider value={LANGUAGE as never}>{view() as never}</LanguageContext.Provider>, host)
  return host
}

const AFFECT: Affect = {
  on: true,
  mood: "Underneath it all: clear grief for Mira.",
  felt: [
    { emotion: "grief", name: "Grief", icon: "🖤", subject: "Mira", intensity: 0.52, phasic: 0.04, tonic: 0.48, fires: 7, latched: false, tokens: 131, stings: true, lingers: true, cap: 0.6, floor: 0, fade: 0.15, scale: 24, perTrigger: 9, realTime: false, every: 16, interval: 400, halfLife: 100, grade: "strong" },
    { emotion: "tired", name: "Tired", icon: "🥱", subject: "", intensity: 0.004, phasic: 0, tonic: 0.004, fires: 0, latched: true, every: 16, interval: null, halfLife: null },
  ],
}

const sized = (root: ParentNode) => {
  for (const track of root.querySelectorAll('[data-slot$="-track"]'))
    (track as HTMLElement).getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 20, right: 100, bottom: 20, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
}

const pointer = (target: Element, type: string, clientX: number) =>
  target.dispatchEvent(new PointerEvent(type, { clientX, button: 0, pointerId: 1, bubbles: true }))

const dragKnob = (knob: Element, from: number, to: number, release = true) => {
  pointer(knob, "pointerdown", from)
  pointer(knob, "pointermove", to)
  if (release) pointer(knob, "pointerup", to)
}

const key = (knob: Element, name: string) => knob.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }))

describe("the strength and half-life scales", () => {
  test("Strength is logarithmic: 0 at the left end, 1 at the right, a hundredth halfway", () => {
    expect(strengthAt(0)).toBe(0)
    expect(strengthAt(1)).toBeCloseTo(1, 9)
    expect(strengthAt(ZERO_ZONE + (1 - ZERO_ZONE) / 2)).toBeCloseTo(0.01, 9)
    for (const value of [0, MIN_STRENGTH, 0.0032, 0.05, 0.2, 1]) expect(strengthAt(strengthPosition(value))).toBeCloseTo(value, 9)
    expect(strengthText(0)).toBe("0")
    expect(strengthText(0.0032)).toBe("0.0032")
    expect(strengthText(0.2)).toBe("0.20")
    expect(intervalText(null)).toBe("∞")
    expect(intervalText(40)).toBe("40")
    expect(intervalText(160_000)).toBe("160k")
  })

  test("the half-life runs from a second to a hundred years and says exactly how long", () => {
    const year = 365.25 * 24 * 3_600
    expect(halfLifeAt(0)).toBeCloseTo(1, 9)
    expect(halfLifeAt(NEVER_ZONE)).toBeCloseTo(MAX_HALF_LIFE, 0)
    expect(halfLifeAt(1)).toBe(Number.POSITIVE_INFINITY)
    for (const seconds of [1, 100, 86_400, 50 * year, MAX_HALF_LIFE]) expect(halfLifeAt(halfLifePosition(seconds)) / seconds).toBeCloseTo(1, 9)
    expect(halfLifeText(100)).toBe("1 min 40 s")
    expect(halfLifeText(3 * 86_400 + 4 * 3_600)).toBe("3 d 4 h")
    expect(halfLifeText(50 * year)).toBe("50 y")
    expect(halfLifeText(null)).toBe("never")
    expect(halfLifeText(0.2)).toBe("0 s")
  })
})

describe("the Emotions tab", () => {
  test("lists every feeling, even a faint one, with how often it comes, its half-life, and how often it was felt", () => {
    const host = mount(() => <EmotionalState affect={AFFECT} onForget={() => undefined} onForgetAll={() => undefined} />)
    const rows = host.querySelectorAll('[data-slot="officer-felt"]')
    expect([...rows].map((row) => row.getAttribute("data-emotion"))).toEqual(["grief", "tired"])
    expect(rows[0]!.textContent).toContain("Mira")
    expect(rows[0]!.querySelector('[data-slot="officer-felt-strength-value"]')!.textContent).toBe("0.04")
    expect(rows[0]!.querySelector('[data-slot="officer-felt-strength-interval"]')!.textContent).toBe("every ≈400 tok")
    expect(rows[0]!.querySelector('[data-slot="officer-felt-lingering-halflife"]')!.textContent).toBe("½ 1 min 40 s")
    expect(rows[1]!.querySelector('[data-slot="officer-felt-strength-interval"]')!.textContent, "strength 0: never").toBe("∞")
    expect(rows[1]!.querySelector('[data-slot="officer-felt-lingering-halflife"]')!.textContent).toBe("½ never")
    expect(rows[0]!.textContent).toContain("felt 7 times · 131 tokens in its thinking")
    expect([...rows[0]!.querySelectorAll('[data-slot="officer-felt-part"]')].map((row) => row.getAttribute("data-part"))).toEqual([
      "strength",
      "lingering",
    ])
    expect(rows[0]!.querySelector('[data-action="officer-felt-soothe"]'), "no Soothe: the sliders do it").toBeNull()
    expect(rows[0]!.querySelector('[data-action="officer-felt-cap"]'), "no separate cap slider").toBeNull()
    expect(rows[1]!.textContent).toContain("stays")
    expect(host.querySelector('[data-slot="officer-mood"]'), "the mood line is no longer printed under the cards").toBeNull()
    expect(host.textContent, "warmth is gone: Sensitivity at the top replaces it").not.toContain("Warmth")
  })

  test("🔴 while Lingering is dragged the mood line it makes shows under it, and goes when the slider is let go", () => {
    const host = mount(() => <EmotionalState affect={AFFECT} onForget={() => undefined} onForgetAll={() => undefined} onSet={() => undefined} />)
    sized(host)
    const first = host.querySelector('[data-slot="officer-felt"][data-emotion="grief"]')!
    const knob = first.querySelector('[data-action="officer-felt-lingering-lingering"]')!
    const preview = () => first.querySelector('[data-slot="officer-mood-preview"]')?.textContent
    expect(preview()).toBeUndefined()
    pointer(knob, "pointerdown", 48)
    pointer(knob, "pointermove", 70)
    expect(preview(), "the word is its strength, whatever is left of its life").toBe("Underneath it all, I feel strong grief for Mira.")
    pointer(knob, "pointermove", 95)
    expect(preview()).toBe("Underneath it all, I feel strong grief for Mira.")
    pointer(knob, "pointermove", 5)
    expect(preview()).toContain("Too faint to be told")
    pointer(knob, "pointerup", 5)
    expect(preview(), "gone once the slider is let go").toBeUndefined()
  })

  test("🔴 a value just let go holds against a refresh that predates it, and gives way once the server has it", async () => {
    const { createSignal } = await import("solid-js")
    const [affect, setAffect] = createSignal<Affect>(AFFECT)
    const host = mount(() => <EmotionalState affect={affect()} onForget={() => undefined} onForgetAll={() => undefined} onSet={() => undefined} />)
    sized(host)
    const first = () => host.querySelector('[data-slot="officer-felt"][data-emotion="grief"]')!
    const side = () => first().querySelector('[data-slot="officer-felt-lingering-halflife"]')!.textContent
    ;(first().querySelector('[data-action="officer-felt-settings"]') as HTMLElement).click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    key(document.body.querySelector('[data-action="officer-felt-halflife-halfLife"]')!, "End")
    expect(side()).toBe("½ never")
    setAffect({ ...AFFECT, felt: AFFECT.felt.map((item) => ({ ...item })) })
    expect(side(), "a stale refresh does not snap it back").toBe("½ never")
    setAffect({ ...AFFECT, felt: [{ ...AFFECT.felt[0]!, halfLife: null }, AFFECT.felt[1]!] })
    expect(side()).toBe("½ never")
    setAffect({ ...AFFECT, felt: [{ ...AFFECT.felt[0]!, halfLife: 3_600 }, AFFECT.felt[1]!] })
    expect(side(), "once the server had it, the server speaks again").toBe("½ 1 h")
    expect(keepDraft(0.5, 0.2, 0, DRAFT_HOLD_MS + 1), "and a hold never outlives its time").toBe(false)
    expect(keepDraft(0.5, 0.2, 0, 10)).toBe(true)
    expect(keepDraft(0.5, 0.5, 0, 10)).toBe(false)
  })

  test("Forget removes one feeling, Forget everything all of them", () => {
    const forgotten: string[] = []
    let all = 0
    const host = mount(() => (
      <EmotionalState affect={AFFECT} onForget={(felt: Felt) => forgotten.push(felt.emotion)} onForgetAll={() => all++} />
    ))
    const first = host.querySelector('[data-slot="officer-felt"]')!
    expect(first.querySelector('[data-action="officer-felt-forget"]')!.textContent).toBe("Forget")
    ;(first.querySelector('[data-action="officer-felt-forget"]') as HTMLElement).click()
    ;(host.querySelector('[data-action="officer-felt-forget-all"]') as HTMLElement).click()
    expect(forgotten).toEqual(["grief"])
    expect(all).toBe(1)
    expect(host.querySelector('[data-action="officer-felt-forget-all"]')!.textContent).toBe("Forget everything")
  })

  test("🔴 Strength is a segment: the white knob drags inside it, the half black, half white ends move it, and it holds while dragging", async () => {
    const { createSignal } = await import("solid-js")
    const set: [string, unknown][] = []
    const [affect, setAffect] = createSignal<Affect>(AFFECT)
    const host = mount(() => (
      <EmotionalState affect={affect()} onForget={() => undefined} onForgetAll={() => undefined} onSet={(felt: Felt, change: unknown) => set.push([felt.emotion, change])} />
    ))
    sized(host)
    const first = () => host.querySelector('[data-slot="officer-felt"][data-emotion="grief"]')!
    const knob = (id: string) => first().querySelector(`[data-action="officer-felt-strength-${id}"]`)!
    const at = (id: string) => Number(knob(id).getAttribute("data-position"))
    expect(knob("floor").getAttribute("data-kind")).toBe("low")
    expect(knob("cap").getAttribute("data-kind")).toBe("high")
    expect(at("floor")).toBe(0)
    expect(at("cap")).toBeCloseTo(strengthPosition(0.6), 3)
    expect(at("sharp")).toBeCloseTo(strengthPosition(0.04), 3)
    const segment = first().querySelector('[data-slot="officer-felt-strength-segment"]') as HTMLElement
    expect(segment.style.width).toBe(`${strengthPosition(0.6) * 100}%`)

    dragKnob(knob("sharp"), at("sharp") * 100, 60, false)
    const held = knob("sharp")
    setAffect({ ...AFFECT, felt: AFFECT.felt.map((item) => ({ ...item })).reverse() })
    sized(host)
    expect(knob("sharp")).toBe(held)
    expect(at("sharp"), "the knob holds where the hand is while the card refreshes").toBeCloseTo(0.6, 3)
    pointer(knob("sharp"), "pointerup", 60)
    expect(set.at(-1)![1]).toEqual({ level: strengthAt(0.6), part: "sharp" })

    dragKnob(knob("sharp"), 60, 99)
    expect((set.at(-1)![1] as { level: number }).level, "it cannot pass the cap").toBeCloseTo(0.6, 6)
    dragKnob(knob("floor"), 0, 40)
    expect(set.at(-1)).toEqual(["grief", { level: strengthAt(0.4), part: "floor" }])
    dragKnob(knob("cap"), at("cap") * 100, 10)
    expect(set.at(-1)).toEqual(["grief", { level: strengthAt(0.4), part: "cap" }])
  })

  test("🔴 where two knobs overlap, a click without dragging sends the top one behind", () => {
    const together = { ...AFFECT, felt: [{ ...AFFECT.felt[0]!, phasic: 0.6, cap: 0.6 }] }
    const set: unknown[] = []
    const host = mount(() => <EmotionalState affect={together} onForget={() => undefined} onForgetAll={() => undefined} onSet={(_: Felt, change: unknown) => set.push(change)} />)
    sized(host)
    const knob = (id: string) => host.querySelector(`[data-action="officer-felt-strength-${id}"]`) as HTMLElement
    const z = (id: string) => Number(knob(id).style.zIndex)
    expect(z("sharp")).toBeGreaterThan(z("cap"))
    const x = strengthPosition(0.6) * 100
    pointer(knob("sharp"), "pointerdown", x)
    pointer(knob("sharp"), "pointerup", x + 1)
    expect(z("cap"), "the cap is on top now").toBeGreaterThan(z("sharp"))
    expect(set, "a click is not a drag").toEqual([])
    pointer(knob("cap"), "pointerdown", x)
    pointer(knob("cap"), "pointerup", x)
    expect(z("sharp")).toBeGreaterThan(z("cap"))
  })

  test("🔴 Lingering and the Settings: half-life to the second or never, every N, fade, scale, real time; a frozen feeling still takes the owner's hand", async () => {
    const { createSignal } = await import("solid-js")
    const set: [string, unknown][] = []
    const [affect, setAffect] = createSignal<Affect>(AFFECT)
    const host = mount(() => (
      <EmotionalState affect={affect()} onForget={() => undefined} onForgetAll={() => undefined} onSet={(felt: Felt, change: unknown) => set.push([felt.emotion, change])} />
    ))
    sized(host)
    const first = () => host.querySelector('[data-slot="officer-felt"][data-emotion="grief"]')!
    dragKnob(first().querySelector('[data-action="officer-felt-lingering-lingering"]')!, 48, 20)
    ;(first().querySelector('[data-action="officer-felt-settings"]') as HTMLElement).click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const settings = document.body.querySelector('[data-slot="officer-felt-settings"]')!
    sized(settings)
    expect(settings.querySelector('[data-slot="officer-felt-halflife-text"]')!.textContent).toBe("1 min 40 s")
    const halfLife = settings.querySelector('[data-action="officer-felt-halflife-halfLife"]')!
    key(halfLife, "End")
    key(halfLife, "Home")
    const every = settings.querySelector('[data-action="officer-felt-every"]') as HTMLInputElement
    expect(every.value).toBe("16")
    every.value = "40"
    every.dispatchEvent(new Event("change", { bubbles: true }))
    dragKnob(settings.querySelector('[data-action="officer-felt-fade-fade"]')!, 15, 50)
    const scale = settings.querySelector('[data-action="officer-felt-scale"]') as HTMLInputElement
    expect(scale.value).toBe("24")
    scale.value = "60"
    scale.dispatchEvent(new Event("change", { bubbles: true }))
    expect(settings.querySelector('[data-slot="officer-felt-line"]')!.textContent).toBe("a line ≈9 tok")
    const realTime = settings.querySelector('[data-action="officer-felt-realtime"]') as HTMLInputElement
    realTime.checked = true
    realTime.dispatchEvent(new Event("change", { bubbles: true }))
    ;(first().querySelector('[data-action="officer-felt-lingering-lock"]') as HTMLElement).click()
    ;(first().querySelector('[data-action="officer-felt-freeze"]') as HTMLElement).click()
    expect(set).toEqual([
      ["grief", { level: 0.2, part: "lingering" }],
      ["grief", { halfLife: "never" }],
      ["grief", { halfLife: 1 }],
      ["grief", { every: 40 }],
      ["grief", { fade: 0.5 * 0.95 }],
      ["grief", { scale: 60 }],
      ["grief", { realTime: true }],
      ["grief", { lock: true, part: "lingering" }],
      ["grief", { lock: true }],
    ])
    setAffect({ ...AFFECT, felt: [{ ...AFFECT.felt[0]!, locked: true, sharpLocked: true, lingeringLocked: true }, AFFECT.felt[1]!] })
    sized(host)
    expect(first().hasAttribute("data-frozen")).toBe(true)
    const strength = first().querySelector('[data-action="officer-felt-strength-sharp"]')!
    expect(strength.getAttribute("tabindex"), "a frozen feeling still takes the owner's hand").toBe("0")
    key(strength, "ArrowLeft")
    expect(set.at(-1)![1]).toEqual({ level: strengthAt(strengthPosition(0.04) - 0.01), part: "sharp" })
    const fleeting = { ...AFFECT, felt: [{ ...AFFECT.felt[0]!, lingers: false }] }
    const again = mount(() => <EmotionalState affect={fleeting} onForget={() => undefined} onForgetAll={() => undefined} />)
    expect(again.querySelector('[data-action="officer-felt-lingering-lingering"]')).toBeNull()
  })

  test("the (?) explains every slider, the lock, the counts and how they play together, in words", () => {
    const strings = en as Record<string, string>
    for (const key of STATE_HELP) expect(strings[`officer.emotions.help.${key}`]?.length ?? 0).toBeGreaterThan(40)
    const help = STATE_HELP.map((key) => strings[`officer.emotions.help.${key}`]).join(" ")
    for (const word of ["floor", "cap", "N/E", "logarithmic", "half-life", "Fade per use", "Lingering", "lock", "Lock feelings", "tokens", "Forget", "Stays", "mood"])
      expect(help).toContain(word)
  })

  test("an empty state says so, and the engine is on only when both switches are", () => {
    const host = mount(() => <EmotionalState affect={{ on: false, mood: "", felt: [] }} onForget={() => undefined} onForgetAll={() => undefined} />)
    expect(host.textContent).toContain("No feelings right now.")
    expect(feelsOf(undefined)).toBe(false)
    expect(feelsOf({ emotions: true })).toBe(false)
    expect(feelsOf({ emotions: true, visceralMode: true })).toBe(true)
    const knobs = sensitivityKnobs({ faint: 0.01, clear: 0.1, overwhelming: 1 }, (grade) => grade)
    expect(knobs.map((knob) => [knob.id, knob.kind])).toEqual([["faint", "low"], ["overwhelming", "high"], ["clear", "value"]])
    expect(knobs.map((knob) => knob.valueText)).toEqual(["0.01", "1", "0.10"])
    expect(chatOf("agt_1")).toBe("ses_agt_1")
  })
})

describe("emotion words", () => {
  test("the editor's rows become a clean synonym map and back", async () => {
    const { synonymMap, synonymRows } = await import("@/components/settings-v2/officer-delivery")
    expect(synonymMap([
      { word: " Adoring ", state: "lovestruck" },
      { word: "", state: "happy" },
      { word: "happy", state: "sad" },
    ])).toEqual({ adoring: "lovestruck" })
    expect(synonymRows({ adoring: "lovestruck", junk: 3 })).toEqual([{ word: "adoring", state: "lovestruck" }])
  })
})
