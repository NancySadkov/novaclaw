import fs from "fs"
import path from "path"
import { describe, expect, test } from "bun:test"
import { dict as en } from "@/i18n/en"
import { bannerMode, supervisorReasonKey } from "./connection-banner"

const base = {
  stream: "reconnecting",
  visible: false,
  longOutage: false,
  restored: false,
  supervisorGaveUp: false,
} as const

describe("connection banner mode", () => {
  test("a troubled stream stays calm and passive until the supervisor gives up", () => {
    expect(bannerMode({ ...base, visible: true })).toBe("reconnecting")
    expect(bannerMode({ ...base, visible: true, longOutage: true })).toBe("still-trying")
    expect(bannerMode({ ...base, stream: "connected", restored: true })).toBe("restored")
    expect(bannerMode(base)).toBe("hidden")
  })

  test("give-up replaces 'still trying' — a bound with no visible end is an infinite retry", () => {
    expect(bannerMode({ ...base, visible: true, longOutage: true, supervisorGaveUp: true })).toBe("stopped")
    expect(bannerMode({ ...base, supervisorGaveUp: true })).toBe("stopped")
  })

  test("a local give-up never accuses a HEALTHY active instance", () => {
    expect(bannerMode({ ...base, stream: "connected", supervisorGaveUp: true })).toBe("hidden")
    expect(bannerMode({ ...base, stream: "connected", restored: true, supervisorGaveUp: true })).toBe("restored")
  })

  test("a restart still in flight keeps the calm copy — only the terminal state escalates", () => {
    expect(bannerMode({ ...base, visible: true, supervisorGaveUp: false })).toBe("reconnecting")
  })

  test("the terminal copy states the stop, the safety, and the repair", () => {
    expect(en["app.connection.stopped.title"]).toContain("stopped")
    expect(en["app.connection.stopped.description"]).not.toContain("clears by itself")
    expect(en["app.connection.stopped.description"]).toContain("stopped trying")
    expect(en["app.connection.stopped.restart"]).toBeTruthy()
  })

  test("supervisor reasons have explicit user-facing copy", () => {
    expect(supervisorReasonKey("crash")).toBe("app.connection.reason.crash")
    expect(supervisorReasonKey("unresponsive")).toBe("app.connection.reason.unresponsive")
    expect(supervisorReasonKey("start-failed")).toBe("app.connection.reason.startFailed")
    expect(supervisorReasonKey("unknown")).toBeUndefined()
  })
})

describe("the terminal panel's reachability is pinned in source", () => {
  const banner = fs.readFileSync(path.join(import.meta.dir, "connection-banner.tsx"), "utf8")
  const app = fs.readFileSync(path.join(import.meta.dir, "..", "app.tsx"), "utf8")

  test("the panel sets pointer-events EXPLICITLY, because the property inherits", () => {
    expect(banner).toContain('"pointer-events-auto": mode() === "stopped"')
  })

  test("ConnectionError reads the supervisor phase, so a mid-outage reload stops promising a rescue", () => {
    expect(app).toContain("useSupervisorPhase")
    expect(app).toContain("supervisorGaveUp()")
  })

  test("both surfaces read ONE source, so they cannot disagree about what is in force", () => {
    expect(banner).toContain('from "@/hooks/use-supervisor-phase"')
    expect(banner).not.toContain("platform.supervisor")
  })
})
