import { describe, expect, test } from "bun:test"
import { foldOpenDefault } from "./reasoning-fold"

describe("foldOpenDefault", () => {
  test("follows the display mode alone", () => {
    expect(foldOpenDefault("open")).toBe(true)
    expect(foldOpenDefault("collapsed")).toBe(false)
  })

  test("takes no run state, so nothing a running agent does can fold or unfold an item", () => {
    expect(foldOpenDefault.length).toBe(1)
  })
})
