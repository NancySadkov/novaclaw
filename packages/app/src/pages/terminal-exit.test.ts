import { describe, expect, test } from "bun:test"
import { shouldKeepExitedTab } from "./terminal-exit"


describe("a clean exit closes, a failure stays", () => {
  test("exit 0 closes the tab", () => {
    expect(shouldKeepExitedTab(0)).toBe(false)
  })

  test("a non-zero exit keeps the tab", () => {
    for (const code of [1, 2, 127, 130, 137, 255]) expect(shouldKeepExitedTab(code)).toBe(true)
  })

  test("a missing code closes rather than stranding a tab nobody can explain", () => {
    expect(shouldKeepExitedTab(undefined)).toBe(false)
  })
})
