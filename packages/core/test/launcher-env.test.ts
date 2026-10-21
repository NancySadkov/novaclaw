import { describe, expect, test } from "bun:test"
import fs from "fs"
import { Flag } from "@novaclaw/core/flag/flag"
import { DESKTOP_SERVER_TS, LAUNCHER_ENV_SCRUB, launcherInjectedNames } from "./fixture/launcher-env"

describe("the test environment is not the launcher's environment", () => {
  test("no install-shape variable survives the preload", () => {
    for (const name of LAUNCHER_ENV_SCRUB) {
      expect(process.env[name]).toBeUndefined()
    }
  })

  test("the flag that the inherited environment moves reads as a bare checkout", () => {
    expect(Flag.NOVACLAW_CLIENT).toBe("cli")
  })

  test("every variable the launcher injects is in the scrub list", () => {
    const injected = launcherInjectedNames(fs.readFileSync(DESKTOP_SERVER_TS, "utf8"))
    expect(injected.length).toBeGreaterThan(0)
    for (const name of injected) {
      expect((LAUNCHER_ENV_SCRUB as readonly string[]).includes(name)).toBe(true)
    }
  })
})
