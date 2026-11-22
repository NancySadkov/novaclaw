import { describe, expect, test } from "bun:test"
import type { NovaGarbVoice } from "@/utils/novagarb-api"
import { STUDIO_DEFAULT_VOICE, styleChoices, voiceChoices } from "@/utils/voice-choices"

const voices: NovaGarbVoice[] = [
  { id: "mine", name: "My own voice", engine: "chatter", kind: "cloned" },
  { id: "af_bella", name: "Bella", engine: "kokoro", kind: "builtin", language: "en" },
  { id: "narrator", name: "Narrator", engine: "chatter", kind: "trained" },
  { id: "am_adam", name: "Adam", engine: "kokoro", kind: "builtin" },
  { id: "odd", name: "Odd one", engine: "future", kind: "borrowed" },
]

describe("the voices an agent can be given", () => {
  test("the studio's default comes first and stores no voice of its own", () => {
    const picker = voiceChoices(voices, "af_bella", undefined)
    expect(picker.choices[0]).toEqual({ value: STUDIO_DEFAULT_VOICE, name: "", group: "default", isStudioDefault: false })
    expect(STUDIO_DEFAULT_VOICE).toBe("")
    expect(picker.current).toBe(picker.choices[0]!)
    expect(voiceChoices(voices, "af_bella", "   ").current.group).toBe("default")
  })

  test("built-in, cloned and trained voices are kept apart, in that order, each in the studio's order", () => {
    const picker = voiceChoices(voices, undefined, undefined)
    expect(picker.choices.map((choice) => `${choice.group}:${choice.value}`)).toEqual([
      "default:",
      "builtin:af_bella",
      "builtin:am_adam",
      "cloned:mine",
      "trained:narrator",
      "other:odd",
    ])
  })

  test("the voice the studio currently uses by default is named and marked, by id or by name", () => {
    const byID = voiceChoices(voices, "af_bella", undefined)
    expect(byID.studioDefaultName).toBe("Bella")
    expect(byID.choices.filter((choice) => choice.isStudioDefault).map((choice) => choice.value)).toEqual(["af_bella"])

    const byName = voiceChoices(voices, "My own voice", undefined)
    expect(byName.studioDefaultName).toBe("My own voice")
    expect(byName.choices.filter((choice) => choice.isStudioDefault).map((choice) => choice.value)).toEqual(["mine"])

    const unknown = voiceChoices(voices, "gone", undefined)
    expect(unknown.studioDefaultName).toBeUndefined()
    expect(unknown.choices.some((choice) => choice.isStudioDefault)).toBe(false)
    expect(voiceChoices([], undefined, undefined).studioDefaultName).toBeUndefined()
  })

  test("a specific voice stays selected, whether it was stored by id or by name", () => {
    expect(voiceChoices(voices, "af_bella", "narrator").current).toMatchObject({ value: "narrator", group: "trained" })
    expect(voiceChoices(voices, "af_bella", "Narrator").current).toMatchObject({ value: "narrator", group: "trained" })
    expect(voiceChoices(voices, "af_bella", "af_bella").current).toMatchObject({ value: "af_bella", isStudioDefault: true })
  })

  test("a stored voice the studio no longer reports is still shown, apart from the usable ones", () => {
    const picker = voiceChoices(voices, "af_bella", "retired")
    expect(picker.current).toEqual({ value: "retired", name: "retired", group: "missing", isStudioDefault: false })
    expect(picker.choices.map((choice) => choice.group).slice(0, 3)).toEqual(["default", "missing", "builtin"])

    const offline = voiceChoices([], undefined, "af_bella")
    expect(offline.choices.map((choice) => choice.group)).toEqual(["default", "missing"])
    expect(offline.current.value).toBe("af_bella")
  })
})

describe("the deliveries an agent's voice can be given", () => {
  const styles = [
    { id: "expressive", name: "Expressive", engine: "kokoro" },
    { id: "joyful", name: "Joyful", engine: "kokoro" },
    { id: "whisper", name: "Whispered", engine: "chatter" },
  ]

  test("only the deliveries of the chosen voice's engine are offered", () => {
    expect(styleChoices(styles, voices, undefined, "af_bella", undefined).styles.map((style) => style.id)).toEqual([
      "expressive",
      "joyful",
    ])
    expect(styleChoices(styles, voices, undefined, "mine", undefined).styles.map((style) => style.id)).toEqual(["whisper"])
    expect(styleChoices(styles, voices, undefined, "odd", undefined).styles).toEqual([])
  })

  test("with no voice chosen the studio's default voice decides, and with neither every delivery is offered", () => {
    expect(styleChoices(styles, voices, "narrator", undefined, undefined).styles.map((style) => style.id)).toEqual(["whisper"])
    expect(styleChoices(styles, voices, undefined, undefined, undefined).styles.length).toBe(3)
  })

  test("a stored delivery the chosen voice cannot do falls back to the voice's own delivery", () => {
    expect(styleChoices(styles, voices, undefined, "af_bella", "joyful").current?.id).toBe("joyful")
    expect(styleChoices(styles, voices, undefined, "mine", "joyful").current).toBeUndefined()
    expect(styleChoices(styles, voices, undefined, "af_bella", "  ").current).toBeUndefined()
  })
})
