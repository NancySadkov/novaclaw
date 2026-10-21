import { describe, expect, test } from "bun:test"
import { featureOrigins, switchStance, type ResolvedConfigLike } from "./config-provenance"


describe("where a switch's value came from", () => {
  test("🔴 a chain layer OUTRANKS the default source — `origin` is checked first", () => {
    const resolved: ResolvedConfigLike = {
      fields: { safeMode: { origin: "ses_parent", source: { kind: "agent" } } },
    }
    expect(featureOrigins(resolved).safeMode).toEqual({ kind: "session" })
  })

  test("the instance default is reported as such, and an absent field yields nothing", () => {
    const resolved: ResolvedConfigLike = { fields: { quality: { source: { kind: "instance" } } } }
    const origins = featureOrigins(resolved)
    expect(origins.quality).toEqual({ kind: "instance" })
    expect(origins.safeMode, "a field the response omits must not invent an origin").toBeUndefined()
  })

  test("an officer's default is attributed to the officer", () => {
    const resolved: ResolvedConfigLike = { fields: { quality: { source: { kind: "agent" } } } }
    expect(featureOrigins(resolved).quality).toEqual({ kind: "officer" })
  })

  test("this chat's choice outranks the kernel answer, then the officer baseline", () => {
    expect(switchStance({ own: false, kernel: true, baseline: true })).toBe(false)
    expect(switchStance({ own: undefined, kernel: true, baseline: false })).toBe(true)
    expect(switchStance({ own: undefined, kernel: undefined, baseline: true })).toBe(true)
  })

  test("no response at all is an empty map, never a throw", () => {
    expect(featureOrigins(undefined)).toEqual({})
    expect(featureOrigins({})).toEqual({})
  })

  test("a field this panel does not show is ignored", () => {
    const resolved: ResolvedConfigLike = { fields: { permissionMode: { source: { kind: "instance" } } } }
    expect(Object.keys(featureOrigins(resolved))).toEqual([])
  })
})
