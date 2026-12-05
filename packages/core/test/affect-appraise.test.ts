import { describe, expect, test } from "bun:test"
import { AffectAppraise } from "../src/affect/appraise"
import { AffectCatalog } from "../src/affect/catalog"
import { AffectDictionary } from "../src/affect/dictionary"
import { AffectEngine } from "../src/affect/engine"
import { AffectSensitivity } from "../src/affect/sensitivity"
import type { NovaGarbClient } from "../src/novagarb/client"

const YEAR = 365.25 * 24 * 3_600

describe("the emotion dictionary", () => {
  test("lists every built-in emotion with its cap, lifespan and decay, embarrassment brief and grief for decades", () => {
    const entries = AffectDictionary.entries(undefined)
    expect(entries.map((entry) => entry.id)).toEqual(AffectCatalog.EMOTIONS.map((emotion) => emotion.id))
    const of = (id: string) => entries.find((entry) => entry.id === id)!
    expect(of("embarrassed")).toMatchObject({ word: "embarrassment", lifespan: 180, cap: 0.2, builtin: true, changed: false })
    expect(of("grief").lifespan).toBe(25 * YEAR)
    expect(of("tired").lifespan, "tiredness lasts until something resolves it").toBeNull()
    expect(of("pain")).toMatchObject({ cap: 0.5, decay: 40 })
    for (const entry of entries) expect(AffectDictionary.dynamicsOf(entry)).toEqual(AffectCatalog.resolve(entry.id).dynamics)
  })

  test("the user's changes and own emotions come through; a new lifespan rescales the lingering layers", () => {
    const entries = AffectDictionary.entries({
      overrides: { grief: { lifespan: 50 * YEAR, cap: 0.4 }, happy: {} },
      custom: [{ word: "Being watched", icon: "👁️", decay: 30 }, { word: "grief" }, { word: "   " }],
    })
    const grief = entries.find((entry) => entry.id === "grief")!
    expect(grief).toMatchObject({ cap: 0.4, lifespan: 50 * YEAR, changed: true })
    const lingering = AffectDictionary.dynamicsOf(grief).layers.filter((layer) => !layer.phasic).map((layer) => layer.halfLife)
    expect(lingering).toEqual([12 * 3_600, 42 * 24 * 3_600, 4 * YEAR, 50 * YEAR])
    expect(entries.find((entry) => entry.id === "happy")!.changed, "an emptied override is a reset").toBe(false)
    const watched = entries.find((entry) => entry.id === "being-watched")!
    expect(watched).toMatchObject({ name: "Being watched", word: "being watched", icon: "👁️", decay: 30, lifespan: 600, builtin: false })
    expect(entries.filter((entry) => entry.id === "grief").length, "a custom word cannot shadow a built-in").toBe(1)
    expect(AffectDictionary.entries({ overrides: { tired: { lifespan: 60 } } }).find((entry) => entry.id === "tired")!.lifespan).toBe(60)
  })
})

describe("appraising what happened with NovaGarb's classifier", () => {
  const fake = (relevance: Record<string, number>, grades: Record<string, AffectSensitivity.Grade>) => {
    const calls: { text: string; options: NovaGarbClient.ClassifyOptions }[] = []
    const client = {
      classify: async (text: string, options: NovaGarbClient.ClassifyOptions) => {
        calls.push({ text, options })
        if (options.mode === "each")
          return {
            model: "laya",
            mode: "each" as const,
            scores: (options.labels ?? []).map((label) => ({ label, score: relevance[label] ?? 0.01 })).sort((a, b) => b.score - a.score),
          }
        const word = /feel (.+?)(?: here)?\?$/.exec(options.question ?? "")![1]!
        const grade = grades[word] ?? "clear"
        return {
          model: options.model ?? "?",
          mode: "one" as const,
          scores: [{ label: grade, score: 0.8 }, ...AffectSensitivity.GRADES.filter((item) => item !== grade).map((label) => ({ label, score: 0.05 }))],
        }
      },
    }
    return { client, calls }
  }

  test("🔴 first the emotions that fit, from the dictionary's words, then how strongly each, on the same model", async () => {
    const { client, calls } = fake({ love: 0.92, happiness: 0.7, surprise: 0.55, pleasure: 0.51, fear: 0.2 }, { love: "strong", happiness: "mild" })
    const entries = AffectDictionary.entries(undefined)
    const picked = await AffectAppraise.appraise(client, { text: "Nancy hugs you tightly.", entries })
    expect(picked.map((item) => [item.entry.id, item.grade])).toEqual([
      ["love", "strong"],
      ["happy", "mild"],
      ["surprise", "clear"],
    ])
    expect(calls[0]!.options).toMatchObject({ mode: "each", question: AffectAppraise.RELEVANCE_QUESTION.felt })
    expect(calls[0]!.options.labels).toEqual(entries.map((entry) => entry.word))
    expect(calls[0]!.options.model, "the first call leaves the model to NovaGarb's default").toBeUndefined()
    expect(calls.slice(1).map((call) => [call.options.mode, call.options.model, call.options.labels])).toEqual([
      ["one", "laya", [...AffectSensitivity.GRADES]],
      ["one", "laya", [...AffectSensitivity.GRADES]],
      ["one", "laya", [...AffectSensitivity.GRADES]],
    ])
    expect(calls[1]!.options.question).toBe("How strongly do you feel love here?")
    const stimuli = AffectAppraise.stimuliOf(picked, { subject: "Nancy", source: "hug" })
    expect(stimuli[0]).toMatchObject({ emotion: "love", grade: "strong", strength: 0, cap: 0.3, subject: "Nancy", source: "hug" })
  })

  test("nothing fits, nothing is felt; a custom emotion is picked like a built-in one", async () => {
    const { client } = fake({}, {})
    expect(await AffectAppraise.appraise(client, { text: "Nancy waves.", entries: AffectDictionary.entries(undefined) })).toEqual([])
    const entries = AffectDictionary.entries({ custom: [{ word: "being watched" }] })
    const watched = fake({ "being watched": 0.8 }, { "being watched": "faint" })
    const picked = await AffectAppraise.appraise(watched.client, { text: "Nancy stares at you.", entries })
    expect(picked.map((item) => [item.entry.id, item.grade])).toEqual([["being-watched", "faint"]])
  })

  test("its own thinking is read as the writer's feelings, through the same dictionary and grades", async () => {
    const { client, calls } = fake({ fear: 0.8 }, { fear: "strong" })
    const picked = await AffectAppraise.appraise(client, {
      text: "If this migration fails again we lose the whole night.",
      entries: AffectDictionary.entries(undefined),
      perspective: "written",
    })
    expect(picked.map((item) => [item.entry.id, item.grade])).toEqual([["scared", "strong"]])
    expect(calls[0]!.options.question).toBe(AffectAppraise.RELEVANCE_QUESTION.written)
    expect(calls[1]!.options.question).toBe("How strongly does the author feel fear?")
  })
})

describe("graded feelings and Sensitivity", () => {
  test("🔴 a grade sets strength from the colleague's Sensitivity and starts the lifespan over; the mood names the grade", () => {
    const sensitivity = { faint: 0.002, clear: 0.05, overwhelming: 0.8 }
    const state = AffectEngine.create(0, { sensitivity, cap: 1 })
    const entry = AffectDictionary.entries(undefined).find((item) => item.id === "embarrassed")!
    AffectEngine.stimulate(state, AffectDictionary.stimulusOf(entry, "strong", { subject: "the meeting", source: "test" }), 0)
    const felt = () => AffectEngine.felt(state).find((item) => item.emotion === "embarrassed")!
    expect(felt().phasic).toBeCloseTo(Math.min(entry.cap, Math.sqrt(0.05 * 0.8)), 6)
    expect(felt().tonic).toBeCloseTo(1, 6)
    expect(felt().grade).toBe("strong")
    expect(felt().halfLife).toBe(180)
    AffectEngine.idle(state, 360_000)
    expect(felt().tonic, "two lifespans later a quarter is left").toBeCloseTo(0.25, 2)
    AffectEngine.stimulate(state, AffectDictionary.stimulusOf(entry, "mild", { subject: "the meeting", source: "test" }), 360_000)
    expect(felt().tonic, "it happened again: the lifespan starts over").toBeCloseTo(1, 6)
    expect(felt().grade).toBe("mild")
    AffectEngine.stimulate(state, { emotion: "embarrassed", subject: "the meeting", strength: 0, set: 0, part: "sharp", manual: true }, 360_000)
    expect(AffectEngine.moodLine(state)).toBe("Underneath it all, I feel mild embarrassment about the meeting.")
  })

  test("the three knobs keep their order, and mild and strong sit halfway on the log scale", () => {
    expect(AffectSensitivity.of({ faint: 0.5, clear: 0.1, overwhelming: 0.2 })).toEqual({ faint: 0.5, clear: 0.5, overwhelming: 0.5 })
    expect(AffectSensitivity.of(undefined)).toEqual(AffectSensitivity.DEFAULT)
    const points = AffectSensitivity.points({ faint: 0.01, clear: 0.1, overwhelming: 1 })
    expect(points.mild).toBeCloseTo(Math.sqrt(0.001), 9)
    expect(points.strong).toBeCloseTo(Math.sqrt(0.1), 9)
    expect(AffectSensitivity.gradeOf(0.3, AffectSensitivity.DEFAULT)).toBe("strong")
    expect(AffectSensitivity.gradeOf(0, AffectSensitivity.DEFAULT)).toBe("faint")
  })
})
