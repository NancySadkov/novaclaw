import { AffectDictionary } from "@novaclaw/core/affect/dictionary"
import { AffectSensitivity } from "@novaclaw/core/affect/sensitivity"
import { afterEach, describe, expect, test } from "bun:test"
import { Dialog as KobalteDialog } from "@kobalte/core/dialog"
import { render } from "solid-js/web"
import { AffectCatalog } from "@novaclaw/core/affect/catalog"
import { Touch } from "@novaclaw/core/visceral/touch"
import { EmotionStir, excitementOf, tuningOf, type Excitement } from "@/components/settings-v2/emotion-stir"
import { TouchEditor, draftOf, idFromLabel, type TouchDraft, type TouchKind } from "@/components/composer/touch-editor"
import { ComposerTouchPalette } from "@/components/composer/visceral-controls"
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

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const stir = (options: { on?: boolean; advanced?: boolean; sent?: Excitement[]; entries?: AffectDictionary.Entry[]; sensitivity?: AffectSensitivity.Sensitivity } = {}) =>
  mount(() => (
    <EmotionStir
      advanced={options.advanced ?? false}
      on={options.on ?? true}
      {...(options.entries === undefined ? {} : { entries: options.entries })}
      {...(options.sensitivity === undefined ? {} : { sensitivity: options.sensitivity })}
      onExcite={(excitement) => {
        options.sent?.push(excitement)
        return Promise.resolve(true)
      }}
    />
  ))

const typeInto = (element: HTMLInputElement | null, value: string) => {
  element!.value = value
  element!.dispatchEvent(new Event("input", { bubbles: true }))
}

describe("adding a feeling in Settings, Emotions", () => {
  test("stirs the picked feeling about someone, and a feeling of the user's own naming", async () => {
    const sent: Excitement[] = []
    const root = stir({ sent })
    expect(root.querySelectorAll('[data-action="prompt-excite-pick"]').length).toBe(AffectDictionary.entries(undefined).length)
    expect(root.querySelector('[data-slot="excite-tune"]')).toBeNull()
    press(root.querySelector('[data-action="prompt-excite-pick"][data-emotion="love"]'))
    expect(root.querySelector('[data-slot="excite-urge"]')!.textContent).toBe(AffectCatalog.byId("love")!.urge)
    typeInto(root.querySelector('[data-action="prompt-excite-subject"]'), "Nancy")
    press(root.querySelector('[data-action="prompt-excite-send"]'))
    typeInto(root.querySelector('[data-action="prompt-excite-custom"]'), "Pride!")
    expect(root.querySelector('[data-action="prompt-excite-pick"][aria-pressed="true"]')).toBeNull()
    press(root.querySelector('[data-action="prompt-excite-send"]'))
    await settle()
    const love = AffectDictionary.entries(undefined).find((entry) => entry.id === "love")!
    expect(sent).toEqual([
      { emotion: "love", strength: 0, grade: "clear", subject: "Nancy", cap: love.cap, dynamics: AffectDictionary.dynamicsOf(love) as never },
      { emotion: "pride", strength: 0, grade: "clear", subject: "Nancy" },
    ])
  })

  test("🔴 the strength is a grade, its hint follows the colleague's Sensitivity, and an emotion of your own from Settings is offered", async () => {
    const sent: Excitement[] = []
    const entries = AffectDictionary.entries({ custom: [{ word: "being watched", icon: "👁️" }] })
    const root = stir({ sent, entries, sensitivity: { faint: 0.001, clear: 0.04, overwhelming: 0.5 } })
    const hint = () => root.querySelector('[data-slot="excite-level"]')!.textContent
    expect(hint()).toBe("≈0.04")
    press(root.querySelector('[data-action="prompt-excite-grade"] [aria-checked="false"]:last-child'))
    expect(hint()).toBe("≈0.50")
    press(root.querySelector('[data-action="prompt-excite-pick"][data-emotion="being-watched"]'))
    press(root.querySelector('[data-action="prompt-excite-send"]'))
    await settle()
    expect(sent[0]).toMatchObject({ emotion: "being-watched", grade: "overwhelming", strength: 0, cap: 0.2 })
  })

  test("nothing can be added while feelings are off or locked", () => {
    const root = stir({ on: false })
    expect(root.querySelector<HTMLButtonElement>('[data-action="prompt-excite-send"]')!.disabled).toBe(true)
  })

  test("Advanced shows the fine-tuning, and only what was changed is sent", () => {
    const root = stir({ advanced: true })
    expect(root.querySelector('[data-slot="excite-tune"]')).not.toBeNull()
    const pain = AffectCatalog.byId("pain")!
    const base = { sensitivity: AffectSensitivity.DEFAULT, subject: "" }
    expect(excitementOf({ ...base, emotion: pain, grade: "overwhelming", soothe: false, tuning: tuningOf(pain) })).toEqual({
      emotion: "pain",
      strength: 0,
      grade: "overwhelming",
    })
    const tuned = excitementOf({
      ...base,
      emotion: pain,
      grade: "clear",
      soothe: false,
      tuning: { ...tuningOf(pain), template: "%E% OUCH", timing: "real", triggerGain: 1.1, minGap: 4, gamma: 2 },
    })
    expect(tuned).toEqual({
      emotion: "pain",
      strength: 0,
      grade: "clear",
      template: "%E% OUCH",
      dynamics: { gamma: 2, triggerGain: 1.1, minGap: 4, timing: "real" },
    })
    expect(excitementOf({ ...base, emotion: pain, grade: "clear", soothe: true })).toEqual({ emotion: "pain", strength: -0.1 })
    const kept = excitementOf({ ...base, emotion: pain, grade: "clear", soothe: false, tuning: { ...tuningOf(pain), latched: true } })
    expect((kept.dynamics?.["layers"] as { halfLife: unknown }[])[1]!.halfLife).toBe("latched")
  })
})

describe("the touch palette and its editor", () => {
  test("a right-click opens the editor for that touch, and the last tile makes a new one", () => {
    const edited: (string | undefined)[] = []
    mount(() => <ComposerTouchPalette onTouch={() => undefined} onEdit={(kind) => edited.push(kind?.id)} />)
    press(document.body.querySelector('[data-action="prompt-touch"]'))
    const hug = document.body.querySelector('[data-action="prompt-touch-pick"][data-touch="hug"]')!
    hug.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))
    expect(edited).toEqual(["hug"])
    press(document.body.querySelector('[data-action="prompt-touch"]'))
    press(document.body.querySelector('[data-action="prompt-touch-new"]'))
    expect(edited).toEqual(["hug", undefined])
  })

  test("a touch with a picture shows the picture instead of its emoji", () => {
    const kinds: Touch.Kind[] = [{ ...Touch.named("wave")!, id: "pat", label: "Pat", image: "data:image/png;base64,AAAA" }]
    mount(() => <ComposerTouchPalette kinds={kinds} onTouch={() => undefined} />)
    press(document.body.querySelector('[data-action="prompt-touch"]'))
    expect(document.body.querySelector('[data-touch="pat"] img')?.getAttribute("src")).toBe("data:image/png;base64,AAAA")
    expect(document.body.querySelector('[data-action="prompt-touch-new"]')).toBeNull()
  })

  test("the editor says the classifier picks the feelings, previews its words and saves a new touch under an id from its name", async () => {
    const saved: TouchDraft[] = []
    const hug: TouchKind = { ...Touch.named("hug")!, builtin: true, changed: false }
    expect(draftOf(hug)).not.toHaveProperty("feelings")
    expect(idFromLabel("  Pat the Back! ")).toBe("pat_the_back")
    let closed = 0
    mount(() => (
      <KobalteDialog open>
        <TouchEditor
          onSave={(draft) => {
            saved.push(draft)
            return Promise.resolve(undefined)
          }}
          onDismiss={() => closed++}
        />
      </KobalteDialog>
    ))
    await settle()
    const editor = document.body.querySelector('[data-component="touch-editor"]')!
    expect(editor.querySelector('[data-slot="touch-editor-feelings"]')!.textContent).toContain("NovaGarb's classifier")
    expect(editor.querySelector('[data-action="touch-editor-feeling-add"]')).toBeNull()
    const label = editor.querySelector<HTMLInputElement>('[data-action="touch-editor-label"]')!
    label.value = "Pat back"
    label.dispatchEvent(new Event("input", { bubbles: true }))
    const felt = editor.querySelector<HTMLInputElement>('[data-action="touch-editor-felt"]')!
    felt.value = "patted your back"
    felt.dispatchEvent(new Event("input", { bubbles: true }))
    expect(editor.querySelector('[data-slot="touch-editor-preview"]')!.textContent).toBe("*You just patted your back gently...*")
    expect(editor.querySelectorAll('[data-action="touch-editor-manner"]').length).toBe(Touch.MANNERS.length)
    press(editor.querySelector('[data-action="touch-editor-manner"][data-manner="casually"]'))
    expect(editor.querySelector('[data-slot="touch-editor-preview"]')!.textContent).toBe("*You just patted your back casually...*")
    press(editor.querySelector('[data-action="touch-editor-save"]'))
    await settle()
    expect([saved[0]!.id, saved[0]!.manner, saved[0]!.userOnly]).toEqual(["pat_back", "casually", false])
    expect(closed).toBe(1)
  })

  test("User Only is off by default, says what it does, and a checked touch is saved for the user alone", async () => {
    const saved: TouchDraft[] = []
    const secret: TouchKind = { ...Touch.named("wave")!, id: "secret_wave", label: "Secret wave", userOnly: true, builtin: false, changed: true }
    expect(draftOf(secret).userOnly).toBe(true)
    expect(draftOf(undefined).userOnly).toBe(false)
    mount(() => (
      <KobalteDialog open>
        <TouchEditor
          onSave={(draft) => {
            saved.push(draft)
            return Promise.resolve(undefined)
          }}
          onDismiss={() => undefined}
        />
      </KobalteDialog>
    ))
    await settle()
    const editor = document.body.querySelector('[data-component="touch-editor"]')!
    const box = editor.querySelector<HTMLInputElement>('[data-action="touch-editor-user-only"]')!
    expect(box.checked).toBe(false)
    expect(editor.querySelector('[data-slot="touch-editor-user-only-hint"]')!.textContent).toBe(en["touch.editor.userOnly.hint"])
    const label = editor.querySelector<HTMLInputElement>('[data-action="touch-editor-label"]')!
    label.value = "Secret wave"
    label.dispatchEvent(new Event("input", { bubbles: true }))
    box.checked = true
    box.dispatchEvent(new Event("change", { bubbles: true }))
    press(editor.querySelector('[data-action="touch-editor-save"]'))
    await settle()
    expect([saved[0]!.id, saved[0]!.userOnly]).toEqual(["secret_wave", true])
  })
})
