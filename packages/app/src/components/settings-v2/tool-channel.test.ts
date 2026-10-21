import { describe, expect, test } from "bun:test"
import { configuredChannel, status, type ConfigLike } from "./tool-channel"


const HERE = "http://spark:8010/v1"

const measured = (
  choice: string,
  rationale = "native dropped an argument",
  endpoint: string | undefined = HERE,
): ConfigLike => ({
  provider_capability: { "p/m": { choice, rationale, measuredAt: 1_700_000_000_000, endpoint } },
})

const configured = (toolChannel: unknown): ConfigLike => ({
  models: { m: { request: { body: { toolChannel } } } },
})

describe("who decided the tool channel", () => {
  test("nothing said anywhere is the protocol default, and says so", () => {
    expect(status(undefined, "p", "m")).toEqual({ channel: "native", source: "default" })
    expect(status({}, "p", "m")).toEqual({ channel: "native", source: "default" })
  })

  test("a measurement is reported as measured, with its reason and its age", () => {
    const result = status(measured("prompted"), "p", "m")
    expect(result.channel).toBe("prompted")
    expect(result.source).toBe("measured")
    expect(result.rationale).toBe("native dropped an argument")
    expect(result.measuredAt).toBe(1_700_000_000_000)
  })

  test("🔴 an operator override WINS and the overridden measurement is still shown", () => {
    const result = status({ ...measured("prompted"), ...configured("native") }, "p", "m")
    expect(result.channel).toBe("native")
    expect(result.source).toBe("configured")
    expect(result.overriddenMeasurement).toEqual({ channel: "prompted", rationale: "native dropped an argument" })
  })

  test("an override that AGREES with the measurement is not reported as a conflict", () => {
    const result = status({ ...measured("prompted"), ...configured("prompted") }, "p", "m")
    expect(result.source).toBe("configured")
    expect(result.overriddenMeasurement).toBeUndefined()
  })

  test("🔴 an inconclusive verdict does not masquerade as a chosen channel", () => {
    for (const choice of ["chat-only", "unknown"] as const) {
      const result = status(measured(choice), "p", "m")
      expect(result.source).toBe("default")
      expect(result.inconclusive).toBe(choice)
    }
  })

  test("🔴 an unknown configured value is IGNORED, mirroring the kernel", () => {
    for (const value of ["Prompted", "text", "", 1, true, null])
      expect(configuredChannel(configured(value), "p", "m")).toBeUndefined()
    expect(status(configured("Prompted"), "p", "m").source).toBe("default")
  })

  test("🔴 a measurement from a DIFFERENT endpoint stops being in force, and says so", () => {
    const result = status(measured("prompted"), "p", "m", "http://elsewhere:9000/v1")
    expect(result.source).toBe("default")
    expect(result.channel).toBe("native")
    expect(result.movedFrom).toBe(HERE)
    expect(result.rationale).toBeUndefined()
  })

  test("a trailing slash is not a move", () => {
    expect(status(measured("prompted"), "p", "m", HERE + "/").movedFrom).toBeUndefined()
  })

  test("🔴 no move is claimed when either side is unknown", () => {
    expect(status(measured("prompted", "why", undefined), "p", "m", HERE).movedFrom).toBeUndefined()
    expect(status(measured("prompted"), "p", "m").movedFrom).toBeUndefined()
    expect(status(measured("prompted"), "p", "m").source).toBe("measured")
  })

  test("an operator override still runs when the endpoint moved, and the move is still reported", () => {
    const cfg = { ...measured("prompted"), ...configured("native") }
    const result = status(cfg, "p", "m", "http://elsewhere:9000/v1")
    expect(result.source).toBe("configured")
    expect(result.channel).toBe("native")
    expect(result.movedFrom).toBe(HERE)
    expect(result.overriddenMeasurement).toBeUndefined()
  })

  test("another model's entries do not leak in", () => {
    expect(status(measured("prompted"), "p", "other").source).toBe("default")
    expect(status(configured("prompted"), "p", "other").source).toBe("default")
  })
})
