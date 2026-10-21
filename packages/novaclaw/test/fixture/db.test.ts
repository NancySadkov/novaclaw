import { afterEach, describe, expect, test } from "bun:test"
import os from "os"
import path from "path"
import { Database } from "@novaclaw/core/database/database"
import { Flag } from "@novaclaw/core/flag/flag"
import { RESETTABLE_DB, assertResettableDatabase, resetDatabase } from "./db"
import { tmpdir } from "./fixture"
import { InstanceRuntime } from "../../src/project/instance-runtime"

describe("resetDatabase", () => {
  const original = Flag.NOVACLAW_DB
  afterEach(() => {
    Flag.NOVACLAW_DB = original
  })

  test("the test process runs against the in-memory database preload.ts pins", () => {
    expect(Flag.NOVACLAW_DB).toBe(RESETTABLE_DB)
    expect(Database.path()).toBe(RESETTABLE_DB)
  })

  test("the guard accepts the in-memory database", () => {
    expect(() => assertResettableDatabase()).not.toThrow()
    expect(() => assertResettableDatabase(RESETTABLE_DB)).not.toThrow()
  })

  test("refuses a file-backed database instead of reporting a reset it did not do", async () => {
    const file = path.join(os.tmpdir(), "novaclaw-db-guard-negative-control.sqlite")
    Flag.NOVACLAW_DB = file

    expect(Database.path()).toBe(file)
    expect(() => assertResettableDatabase()).toThrow(/only supports NOVACLAW_DB/)
    expect(() => assertResettableDatabase()).toThrow("novaclaw-db-guard-negative-control.sqlite")
    await expect(resetDatabase()).rejects.toThrow(/only supports NOVACLAW_DB/)
  })

  test("disposes live instances (it may be a no-op for the DB, never a no-op outright)", async () => {
    await using dir = await tmpdir()

    const first = await InstanceRuntime.load({ directory: dir.path })
    const cached = await InstanceRuntime.load({ directory: dir.path })
    expect(cached).toBe(first)

    await resetDatabase()

    const afterReset = await InstanceRuntime.load({ directory: dir.path })
    expect(afterReset).not.toBe(first)

    await InstanceRuntime.disposeAllInstances()
  }, 30_000)
})
