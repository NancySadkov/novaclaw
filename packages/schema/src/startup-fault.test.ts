import { describe, expect, test } from "bun:test"
import { StartupFault } from "./startup-fault"

describe("StartupFault", () => {
  test("round-trips a one-line fault and a fault with a detail", () => {
    const oneLine = StartupFault.read(StartupFault.render({ message: "Configuration is invalid" }))
    expect(oneLine).toEqual({ message: "Configuration is invalid" })

    const twoLine = StartupFault.read(
      StartupFault.render({
        message: "Configuration is invalid at sqlite-stores",
        detail: "Unrecognized key: disabled_providers",
      }),
    )
    expect(twoLine).toEqual({
      message: "Configuration is invalid at sqlite-stores",
      detail: "Unrecognized key: disabled_providers",
    })
  })

  test("reads NOTHING out of a body that is not a fault", () => {
    expect(StartupFault.read(undefined)).toBeUndefined()
    expect(StartupFault.read(null)).toBeUndefined()
    expect(StartupFault.read("Configuration is invalid")).toBeUndefined()
    expect(StartupFault.read({ fault: { message: "looks right" } })).toBeUndefined()
    expect(StartupFault.read({ degraded: true })).toBeUndefined()
    expect(StartupFault.read({ degraded: true, fault: {} })).toBeUndefined()
    expect(StartupFault.read({ degraded: true, fault: { message: "" } })).toBeUndefined()
    expect(StartupFault.read({ degraded: true, fault: { message: "   " } })).toBeUndefined()
    expect(StartupFault.read({ degraded: true, fault: { message: 42 } })).toBeUndefined()
  })

  test("an empty detail is an ABSENCE, not a blank line in front of the user", () => {
    expect(StartupFault.read(StartupFault.render({ message: "m", detail: "" }))).toEqual({ message: "m" })
    expect(StartupFault.describe({ message: "m", detail: "" })).toBe("m")
  })

  test("describe is the one rendering a person reads", () => {
    expect(StartupFault.describe({ message: "m" })).toBe("m")
    expect(StartupFault.describe({ message: "m", detail: "d" })).toBe("m\nd")
  })

  test("a fault is never a success status", () => {
    expect(StartupFault.STATUS).toBe(503)
    expect(StartupFault.HEADER).toBe("x-novaclaw-fault")
  })
})
