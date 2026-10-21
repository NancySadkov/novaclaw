import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { InstanceLock } from "../src/database/instance-lock"

describe("one server per database, decided at launch", () => {
  const withDir = (run: (databaseFile: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), "instance-lock-"))
    try {
      run(join(dir, "novaclaw.db"))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  test("🔴 the second claim is refused, and the message names the holder and the way out", () => {
    withDir((databaseFile) => {
      const release = InstanceLock.claim(databaseFile)
      let thrown: unknown
      try {
        InstanceLock.claim(databaseFile)
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(InstanceLock.AnotherInstanceRunningError)
      const message = (thrown as Error).message
      expect(message).toContain("already running against this database")
      expect(message).toContain(`pid ${process.pid}`)
      expect(message).toContain("can corrupt it")
      expect(message).toContain("--home")
      expect(message).toContain("NOVACLAW_DB")
      expect((thrown as InstanceLock.AnotherInstanceRunningError).ownerPID).toBe(process.pid)
      release()
    })
  })

  test("releasing makes the database claimable again, so a restart is not a lockout", () => {
    withDir((databaseFile) => {
      InstanceLock.claim(databaseFile)()
      const release = InstanceLock.claim(databaseFile)
      release()
    })
  })

  test("a claim left by a process that is GONE is stale, not a lockout", () => {
    withDir((databaseFile) => {
      writeFileSync(InstanceLock.lockFileFor(databaseFile), JSON.stringify({ pid: 999_999_999, startedAt: Date.now() }))
      const release = InstanceLock.claim(databaseFile)
      release()
    })
  })

  test("an unreadable claim is treated as no claim rather than as a held one", () => {
    withDir((databaseFile) => {
      writeFileSync(InstanceLock.lockFileFor(databaseFile), "")
      const release = InstanceLock.claim(databaseFile)
      release()
    })
  })
})
