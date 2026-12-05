import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Visceral } from "@novaclaw/core/visceral"
import * as DiaryWords from "@novaclaw/core/diary/words"
import { VisceralScan } from "@novaclaw/core/visceral/scan"

const AT = Date.UTC(2026, 10, 29, 14, 5, 0)
let acted = 0
const host: Visceral.Host = {
  now: () => AT,
  evaluate: () => Effect.succeed({ value: "?" }),
  showEmotion: () => Effect.sync(() => void acted++),
  react: () => Effect.sync(() => (acted++, "reacted" as const)),
  touch: () => Effect.sync(() => void acted++),
  act: () => Effect.sync(() => void acted++),
}
const definitions = Visceral.enabled({ emotion: true, react: true, touch: false, calc: true, act: [], diary: false })
const write = (name: string, ...args: string[]) => VisceralScan.write(name, args)
const result = (text: string) => Visceral.render(Visceral.said(text))
const answer = (text: string) => Effect.runPromise(Visceral.answerQuestions(text, definitions, host))

describe("viscerals written into a summary are answered before it becomes the context", () => {
  test("🔴 ~date~ and ~time~ get their answers right after them, as the live stream writes them", async () => {
    const summary = `${write("date")} ${write("time")}\n\n## Goal\n- finish the parser`
    const answered = await answer(summary)
    expect(answered).toContain(`${write("date")}${result(`Today is ${DiaryWords.dateOf(AT)}`)}`)
    expect(answered).toContain(`${write("time")}${result(`It is ${DiaryWords.timeAt(AT)} (${DiaryWords.zoneAt(AT)})`)}`)
    expect(answered).toContain("## Goal\n- finish the parser")
  })

  test("arithmetic is answered too", async () => {
    expect(await answer(`The stay costs ${write("calc", "3*129")} in total.`)).toContain(`${write("calc", "3*129")} Calculated 387.`)
  })

  test("🔴 a visceral that ACTS is left as written: a summary is a record, and replaying it would act twice", async () => {
    acted = 0
    const summary = `I showed ${write("emotion", "Hopeful")} and reacted ${write("react", "👍")}.`
    expect(await answer(summary)).toBe(summary)
    expect(acted).toBe(0)
  })

  test("a summary with no viscerals comes back unchanged", async () => {
    expect(await answer("## Goal\n- nothing to ask")).toBe("## Goal\n- nothing to ask")
  })
})
