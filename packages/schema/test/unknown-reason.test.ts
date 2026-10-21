import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { UnknownReason } from "@novaclaw/schema/unknown-reason"


const decode = Schema.decodeUnknownSync(UnknownReason.Reason)

describe("the unknowns vocabulary", () => {
  test("carries exactly the four reasons, and rejects an invented fifth", () => {
    for (const reason of ["not-applicable", "not-measured", "measurement-failed", "incomplete"] as const)
      expect(decode(reason)).toBe(reason)
    expect(() => decode("unknown" as UnknownReason.Reason)).toThrow()
  })

  test("🔴 only `not-measured` is obtainable — the reader can run something", () => {
    expect(UnknownReason.isObtainable("not-measured")).toBe(true)
    expect(UnknownReason.isObtainable("measurement-failed")).toBe(false)
    expect(UnknownReason.isObtainable("not-applicable")).toBe(false)
    expect(UnknownReason.isObtainable("incomplete")).toBe(false)
  })

  test("🔴 only `incomplete` leaves a usable value, and it is a FLOOR", () => {
    expect(UnknownReason.isFloor("incomplete")).toBe(true)
    for (const reason of ["not-applicable", "not-measured", "measurement-failed"] as const)
      expect(UnknownReason.isFloor(reason)).toBe(false)
  })

  test("`not-applicable` is the one that stops the reader", () => {
    expect(UnknownReason.STOPS_THE_READER).toBe("not-applicable")
  })

  test("🔴 the two easiest to get backwards map the way the report argued", () => {
    expect(UnknownReason.FROM_EXISTING_SPELLING["unsampled"]).toBe("not-measured")
    expect(UnknownReason.FROM_EXISTING_SPELLING["discarded"]).toBe("measurement-failed")
  })

  test("🔴 the win32 enclosure is NOT-MEASURED, never not-applicable", () => {
    expect(UnknownReason.FROM_EXISTING_SPELLING["enclosure:win32"]).toBe("not-measured")
  })

  test("a refusal's null exit code IS not-applicable — the blank is correct", () => {
    expect(UnknownReason.FROM_EXISTING_SPELLING["exit_code:null-on-refusal"]).toBe("not-applicable")
  })

  test("every mapped spelling decodes as a real reason", () => {
    for (const [spelling, reason] of Object.entries(UnknownReason.FROM_EXISTING_SPELLING))
      expect(decode(reason), `${spelling} maps to something outside the vocabulary`).toBe(reason)
  })
})
