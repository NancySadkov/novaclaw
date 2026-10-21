import { describe, expect, test } from "bun:test"
import { offeredFonts } from "./fonts"

describe("which fonts a picker offers", () => {
  const present = (family: string) => family === "Consolas" || family === "Menlo"

  test("everything we ship is offered without being measured", () => {
    const offered = offeredFonts({
      bundled: ["Inter", "JetBrainsMono Nerd Font Mono"],
      candidates: [],
      present: () => false,
      current: undefined,
    })
    expect(offered).toEqual(["Inter", "JetBrainsMono Nerd Font Mono"])
  })

  test("candidates are filtered to what this machine actually has", () => {
    const offered = offeredFonts({
      bundled: [],
      candidates: ["Consolas", "Fira Code", "Menlo"],
      present,
      current: undefined,
    })
    expect(offered).toEqual(["Consolas", "Menlo"])
  })

  test("a value already set is always offered, even if unknown and unmeasurable", () => {
    const offered = offeredFonts({
      bundled: ["Inter"],
      candidates: ["Consolas"],
      present,
      current: "Comic Sans MS",
    })
    expect(offered).toContain("Comic Sans MS")
  })

  test("a current value that is already listed does not appear twice", () => {
    const offered = offeredFonts({ bundled: ["Inter"], candidates: [], present, current: "Inter" })
    expect(offered).toEqual(["Inter"])
  })

  test("blank and whitespace-only current values add nothing", () => {
    for (const current of [undefined, "", "   "]) {
      expect(offeredFonts({ bundled: ["Inter"], candidates: [], present, current })).toEqual(["Inter"])
    }
  })
})
