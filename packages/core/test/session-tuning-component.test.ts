import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { SessionComponentRegistry } from "@novaclaw/core/session/component-registry"
import { SESSION_CONFIG_FIELDS } from "@novaclaw/core/session/config-resolve"
import { SessionFeature } from "@novaclaw/schema/session-feature"


const codecKeys = Object.keys(SessionComponentRegistry.Tuning.fields).sort()

describe("the tuning component's key set", () => {
  test("the codec covers exactly the canonical feature union", () => {
    expect(codecKeys).toEqual([...SessionFeature.Name.literals].sort())
  })

  test("every switch is a real session config component with a column", () => {
    for (const name of codecKeys) {
      const field = SESSION_CONFIG_FIELDS[name as keyof typeof SESSION_CONFIG_FIELDS]
      expect(field, `${name} is in the tuning codec but is not a session config field`).toBeDefined()
      expect(field.column, `${name} has no column to project onto`).toBeTruthy()
    }
  })

  test("🔴 every switch is OPTIONAL — absent means inherit, never off", () => {
    const fields = SessionComponentRegistry.Tuning.fields as Record<string, unknown>
    for (const name of codecKeys) {
      const decoded = Schema.decodeUnknownResult(SessionComponentRegistry.Tuning)({ [name]: true })
      expect(decoded._tag, `${name} could not be written on its own`).toBe("Success")
      expect(fields[name]).toBeDefined()
    }
    expect(Schema.decodeUnknownResult(SessionComponentRegistry.Tuning)({})._tag).toBe("Success")
  })

  test("a non-boolean stance is refused", () => {
    for (const bad of [{ safeMode: "on" }, { safeMode: 1 }, { safeMode: null }]) {
      expect(Schema.decodeUnknownResult(SessionComponentRegistry.Tuning)(bad)._tag).toBe("Failure")
    }
  })

  // ⚠️ **An unknown switch is REFUSED on the write path, and that is pinned at the REGISTRY, not
  // here.** `session-component-registry.test.ts` → *"a write with an unknown key is REFUSED, not
  // silently dropped"* drives `registry.put` and `registry.validate`, both of which decode with
  // `onExcessProperty: "error"`, and carries the negative control. A test here could only assert
  // `Schema.decodeUnknownResult(Tuning)` on a bare codec — which measures Effect's default, not
  // this product's behaviour, and would stay green whatever the registry did. Do not add one.
})

describe("the tuning component is declared", () => {
  test("`tuning` is a kernel kind and is no longer only a reserved name", () => {
    expect(SessionComponentRegistry.KERNEL_KIND_NAMES).toContain("tuning")
    expect(SessionComponentRegistry.Tuning).toBeDefined()
  })

  test("the panel's eight switches all reach it", () => {
    expect(codecKeys.length).toBe(8)
  })
})
