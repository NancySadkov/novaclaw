import { expect, test } from "bun:test"
import { movedAsideNotice, movedAsidePath, recoveryChoices } from "./boot-recovery"

test("🔴 a known database offers the repair, not just a description of it", () => {
  const choices = recoveryChoices("/home/me/.novaclaw/novaclaw.db")
  expect(choices.map((choice) => choice.action)).toEqual(["move-aside", "open-folder", "export-logs", "quit"])
  expect(choices[0]?.label).toContain("Move database aside")
})

test("🔴 no path means no button that would have to name one", () => {
  const choices = recoveryChoices(undefined)
  expect(choices.map((choice) => choice.action)).toEqual(["export-logs", "quit"])
})

test("quit is always available and always last", () => {
  for (const path of ["/db/novaclaw.db", undefined]) {
    const choices = recoveryChoices(path)
    expect(choices.at(-1)?.action).toBe("quit")
  }
})

test("🔴 the moved-aside name contains no character Windows refuses", () => {
  const moved = movedAsidePath("C:\\Users\\me\\AppData\\novaclaw.db", "2026-08-28T06:15:42.123Z")
  expect(moved).toBe("C:\\Users\\me\\AppData\\novaclaw.db.unusable-2026-08-28T06-15-42-123Z")
  expect(moved.slice(2)).not.toContain(":")
  expect(moved).not.toContain("*")
  expect(moved).not.toContain("?")
})

test("the original path is a prefix, so the file sorts beside its replacement", () => {
  const path = "/home/me/.novaclaw/novaclaw.db"
  expect(movedAsidePath(path, "2026-08-28T06:15:42.123Z").startsWith(`${path}.`)).toBe(true)
})

test("distinct timestamps never collide, so a second attempt cannot overwrite the first", () => {
  const path = "/home/me/.novaclaw/novaclaw.db"
  const first = movedAsidePath(path, "2026-08-28T06:15:42.123Z")
  const second = movedAsidePath(path, "2026-08-28T06:15:43.000Z")
  expect(first).not.toBe(second)
})

test("the notice names the file and says nothing was deleted", () => {
  const notice = movedAsideNotice("/home/me/.novaclaw/novaclaw.db.unusable-2026-08-28T06-15-42-123Z")
  expect(notice).toContain("/home/me/.novaclaw/novaclaw.db.unusable-2026-08-28T06-15-42-123Z")
  expect(notice).toContain("Nothing was deleted")
})
