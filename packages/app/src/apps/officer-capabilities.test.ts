import { expect, test } from "bun:test"
import { officerCapabilities, withComputerUse, withToolOverride } from "./officer-capabilities"

test("reads full access and computer use from the officer's own config", () => {
  const capabilities = officerCapabilities({ fullAccess: true, tools: { bash: true, computer: false } })
  expect(capabilities.fullAccess).toBe(true)
  expect(capabilities.computerUse).toBe(false)
  expect(capabilities.tools).toEqual({ bash: true, computer: false })
})

test("full access is opt-in and computer use is on unless switched off", () => {
  expect(officerCapabilities(undefined)).toEqual({ fullAccess: false, tools: {}, computerUse: true })
  expect(officerCapabilities({ fullAccess: "yes" }).fullAccess).toBe(false)
})

test("computer use is a tool switch, and turning it back on removes the override", () => {
  expect(withComputerUse({ bash: true }, false)).toEqual({ bash: true, computer: false })
  expect(withComputerUse({ bash: true, computer: false }, true)).toEqual({ bash: true })
  expect(withToolOverride({ bash: true }, "bash")).toEqual({})
  expect(withToolOverride({}, "read", false)).toEqual({ read: false })
})
