import { describe, expect, test } from "bun:test"
import { SessionTitle } from "@novaclaw/core/session/title"


describe("the named default is still recognisable as a placeholder", () => {
  test("the plain, folder-named and legacy forms all count", () => {
    expect(SessionTitle.isDefault("New session")).toBe(true)
    expect(SessionTitle.isDefault("Child session")).toBe(true)
    expect(SessionTitle.isDefault("New session - 2026-08-24T10:00:00.000Z")).toBe(true)
    expect(SessionTitle.isDefault("New session in ledger")).toBe(true)
    expect(SessionTitle.isDefault("New session in my project (v2)")).toBe(true)
  })

  test("🔴 a REAL name is not a default", () => {
    expect(SessionTitle.isDefault("Ledger review")).toBe(false)
    expect(SessionTitle.isDefault("Pictor")).toBe(false)
    expect(SessionTitle.isDefault("Notes in the ledger")).toBe(false)
  })

  test("⚠️ a name that merely STARTS like the default is not one", () => {
    expect(SessionTitle.isDefault("New sessions to plan")).toBe(false)
    expect(SessionTitle.isDefault("New session in")).toBe(false)
  })
})
