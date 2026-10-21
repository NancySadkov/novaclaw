import { describe, expect, test } from "bun:test"
import { Cause } from "effect"

import { describeSidecarFailure } from "./boot"

const unusable = (summary: string, repair: readonly string[]) =>
  Cause.die({
    _tag: "DatabaseUnusable",
    message: summary,
    fault: { kind: "foreign", path: "C:/data/novaclaw.db", summary, repair, detail: "pretty cause here" },
  })

describe("a sidecar that refused because the database is unusable", () => {
  test("🔴 reports the database's OWN summary, not a pretty-printed cause", () => {
    const failure = describeSidecarFailure(unusable("This database belongs to a newer NovaClaw.", []), "health")
    expect(failure.summary).toBe("This database belongs to a newer NovaClaw.")
  })

  test("🔴 carries the repair steps — the actionable half the Fault exists for", () => {
    const failure = describeSidecarFailure(
      unusable("This database belongs to a newer NovaClaw.", ["Update NovaClaw.", "Or point it elsewhere."]),
      "health",
    )
    expect(failure.detail).toContain("Update NovaClaw.")
    expect(failure.detail).toContain("Or point it elsewhere.")
  })

  test("it is an `error`, never a `timeout` — the sidecar answered, it refused", () => {
    expect(describeSidecarFailure(unusable("x", []), "health").kind).toBe("error")
  })

  test("an ordinary failure is untouched", () => {
    const failure = describeSidecarFailure(Cause.die(new Error("something else")), "health")
    expect(failure.summary).not.toBe("x")
    expect(failure.code).toContain("health")
  })
})
