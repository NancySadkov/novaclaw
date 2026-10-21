import { describe, expect, test } from "bun:test"
import { DatabasePath } from "../src/database/db-path"
import { Flag } from "../src/flag/flag"

const withFlag = (value: string | undefined, run: () => void) => {
  const original = Flag.NOVACLAW_DB
  Flag.NOVACLAW_DB = value
  try {
    run()
  } finally {
    Flag.NOVACLAW_DB = original
  }
}

describe("the real database is unreachable from a test run", () => {
  test("🔴 refuses the default path when NODE_ENV=test and nothing was pinned", () => {
    expect(process.env.NODE_ENV).toBe("test")
    withFlag(undefined, () => {
      expect(() => DatabasePath.path()).toThrow(/Refusing to open the real instance database/)
    })
  })

  test("the refusal names the cause and the fix, not just the symptom", () => {
    withFlag(undefined, () => {
      const message = (() => {
        try {
          DatabasePath.path()
          return ""
        } catch (error) {
          return error instanceof Error ? error.message : String(error)
        }
      })()
      expect(message).toContain("NODE_ENV=test")
      expect(message).toContain("preload")
      expect(message).toContain("NOVACLAW_DB")
      expect(message).toContain("wrong")
    })
  })

  test("an EXPLICIT database is still allowed — stating intent is the escape hatch", () => {
    withFlag(":memory:", () => expect(DatabasePath.path()).toBe(":memory:"))
    const explicit = process.platform === "win32" ? "C:\\tmp\\probe.db" : "/tmp/probe.db"
    withFlag(explicit, () => expect(DatabasePath.path()).toBe(explicit))
  })
})
