import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const windows = readFileSync(new URL("./windows.ts", import.meta.url), "utf8")
const code = windows
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n")
  .filter((line) => !line.trim().startsWith("//"))
  .join("\n")

describe("the renderer watchdog is armed, and armed on the right events", () => {
  test("an unresponsive window arms the watchdog", () => {
    expect(code).toMatch(/win\.on\("unresponsive",[\s\S]*?watchdog\.arm\(\)/)
  })

  test("🔴 a window that RECOVERS disarms it before anything else", () => {
    const handler = /win\.on\("responsive",[\s\S]*?\}\)/
      .exec(code)?.[0]
    expect(handler, "the responsive handler must still be findable — a rename must fail here").toBeDefined()
    expect(handler!.indexOf("watchdog.disarm()")).toBeGreaterThan(-1)
    expect(handler!.indexOf("watchdog.disarm()")).toBeLessThan(handler!.indexOf("sampler.stopAndFlush()"))
  })

  test("a closed window disarms it, so a reload cannot fire into a window that is gone", () => {
    expect(code).toMatch(/win\.on\("closed", \(\) => watchdog\.disarm\(\)\)/)
  })

  test("the stack sampler is still started — the diagnosis is not traded for the cure", () => {
    expect(code).toMatch(/win\.on\("unresponsive",[\s\S]*?sampler\.start\(\)/)
  })
})

describe("the old dead end is gone", () => {
  test("🔴 being frozen no longer opens a dialog before the shell has tried to fix it", () => {
    expect(windows).not.toMatch(/You can relaunch the app/)
    const onUnresponsive = /win\.on\("unresponsive",[\s\S]*?\n  \}\)/.exec(code)?.[0]
    expect(onUnresponsive, "the unresponsive handler must remain findable").toBeDefined()
    expect(onUnresponsive).not.toMatch(/show\(/)
  })

  test("the watchdog gets its grace period before a person is asked to intervene", () => {
    expect(code).toMatch(/onGivenUp:[\s\S]*?void show\(/)
    expect(code).not.toMatch(/onRecovered:[\s\S]{0,200}?void show\(/)
  })

  test("a recovery is logged, so the reload is visible in the record rather than silent", () => {
    expect(code).toContain("renderer recovered by reload")
    expect(code).toContain("renderer did not recover")
  })
})
