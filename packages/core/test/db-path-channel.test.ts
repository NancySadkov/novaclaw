import { describe, expect, test } from "bun:test"
import { join } from "path"
import { DatabasePath } from "../src/database/db-path"

const data = "C:\\data"
const file = (channel: string, disableChannelDb: boolean) =>
  DatabasePath.instanceDatabaseFile({ channel, disableChannelDb, data })

describe("db-path: the channel catalog contract", () => {
  test("a RELEASE channel IS the instance database", () => {
    for (const channel of ["latest", "beta", "prod"])
      expect(file(channel, false)).toBe(join(data, "novaclaw.db"))
  })

  test("the flag is what points a source run at the instance database", () => {
    expect(file("local", true)).toBe(join(data, "novaclaw.db"))
    expect(file("dev", true)).toBe(join(data, "novaclaw.db"))
  })

  test("without it, a non-release channel gets its OWN catalog — a DIFFERENT file", () => {
    const own = file("local", false)
    expect(own).toBe(join(data, "novaclaw-local.db"))
    expect(own).not.toBe(file("local", true))
  })

  test("the boot notice names the file, and warns when it is not the real one", () => {
    const real = join(data, "novaclaw.db")
    expect(DatabasePath.databaseNotice({ file: real, real })).toEqual([`novaclaw server database ${real}`])
    const warned = DatabasePath.databaseNotice({ file: file("local", false), real })
    expect(warned).toHaveLength(2)
    expect(warned[0]).toContain(file("local", false))
    expect(warned[1]).toContain("NOVACLAW_DISABLE_CHANNEL_DB=1")
    expect(warned[1]).toContain(real)
  })
})
