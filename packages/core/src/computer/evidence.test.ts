import { describe, expect, test } from "bun:test"
import { ComputerEvidence as CE } from "./evidence"


const MOM_BEFORE = "6e52faf7b57c62d6"
const MOM_AFTER = "aa5a00ee55c3bb6f"
const REGION_IDLE = "84624392"
const FRAME_BEFORE = "a34d5244"
const FRAME_AFTER = "dc5020c7"
const REGION_CHANGED = "synthetic:region-after"

const ok = CE.captured
const bad = CE.captureFailed

const probe = (over: Partial<CE.Input> = {}): CE.Input => ({
  kind: "click",
  watchIdlePair: [ok(REGION_IDLE), ok(REGION_IDLE)],
  watchAfter: ok(REGION_IDLE),
  frameIdlePair: [ok(FRAME_BEFORE), ok(FRAME_BEFORE)],
  frameAfter: ok(FRAME_AFTER),
  ...over,
})


describe("🔴 G2 — a failed capture beats every other reading", () => {
  test("a failed after-capture is NOT a no-visible-effect, even though the digests would match", () => {
    const result = CE.attribute(probe({ watchAfter: bad("scrot exited 1") }))
    expect(result.kind).toBe("capture-failed")
    expect(CE.attribute(probe()).kind).toBe("no-visible-effect")
  })

  test("either idle capture failing is fatal too, and the failures are named", () => {
    const result = CE.attribute(
      probe({ watchIdlePair: [bad("no such file"), ok(REGION_IDLE)], watchAfter: bad("timed out") }),
    )
    expect(result.kind).toBe("capture-failed")
    if (result.kind !== "capture-failed") return
    expect(result.failed.map((f) => f.capture)).toEqual(["watchIdlePair[0]", "watchAfter"])
    expect(result.failed[0]?.reason).toBe("no such file")
  })

  test("the advice says why an unchanged digest is not evidence here", () => {
    const result = CE.attribute(probe({ watchAfter: bad("boom") }))
    if (result.kind !== "capture-failed") throw new Error("expected capture-failed")
    expect(result.advice).toContain("scrot -o")
    expect(result.advice).toContain("NOT")
  })

  test("a failed FRAME capture is advisory only — the watch verdict survives, degraded", () => {
    const result = CE.attribute(probe({ frameAfter: bad("scrot exited 1") }))
    expect(result.kind).toBe("no-visible-effect")
    if (result.kind !== "no-visible-effect") return
    expect(result.frame.known).toBe(false)
    if (result.frame.known) return
    expect(result.frame.reason).toContain("frameAfter")
  })

  test("🔴 an unknown frame never reads as `not animated` — the permissive direction is refused", () => {
    const result = CE.attribute(probe({ frameIdlePair: [bad("x"), bad("y")], frameAfter: bad("z") }))
    if (result.kind !== "no-visible-effect") throw new Error("expected no-visible-effect")
    expect(result.frame.known).toBe(false)
    expect(result.corroboratedByFrame).toBe(false)
  })
})


describe("rung 1 on the REAL substrate digests", () => {
  test("🔴 the 08-06 probe: a quiet region while the frame moves is the STRONGEST negative", () => {
    const result = CE.attribute(probe())
    expect(result.kind).toBe("no-visible-effect")
    if (result.kind !== "no-visible-effect") return
    expect(result.corroboratedByFrame).toBe(true)
    expect(result.frame).toEqual({ known: true, animated: false, changed: true })
    expect(result.advice).toContain("autolock")
    expect(result.settled).toBe(false)
  })

  test("…and it is corroboration, not a constant: a still frame does not corroborate", () => {
    const result = CE.attribute(probe({ frameAfter: ok(FRAME_BEFORE) }))
    if (result.kind !== "no-visible-effect") throw new Error("expected no-visible-effect")
    expect(result.corroboratedByFrame).toBe(false)
  })

  test("a still region that CHANGED is attributed", () => {
    const result = CE.attribute(probe({ watchAfter: ok(REGION_CHANGED) }))
    expect(result.kind).toBe("attributed")
    if (result.kind !== "attributed") return
    expect(result.late).toBe(false)
    expect(result.verdict.kind).toBe("changed")
  })

  test("🔴 the same change on a region that was already MOVING is not attributed — changed is WEAK", () => {
    const result = CE.attribute(
      probe({ watchIdlePair: [ok(MOM_BEFORE), ok(MOM_AFTER)], watchAfter: ok(REGION_CHANGED) }),
    )
    expect(result.kind).toBe("needs-adjudication")
    if (result.kind !== "needs-adjudication") return
    expect(result.reason).toContain("animates")
    expect(
      CE.attribute(probe({ watchIdlePair: [ok(MOM_AFTER), ok(MOM_AFTER)], watchAfter: ok(REGION_CHANGED) })).kind,
    ).toBe("attributed")
  })

  test("🔴 UNCHANGED convicts whether or not the region animates — the asymmetry, inherited", () => {
    for (const idle of [
      [ok(REGION_IDLE), ok(REGION_IDLE)],
      [ok(MOM_BEFORE), ok(REGION_IDLE)],
    ] as const) {
      const result = CE.attribute(probe({ watchIdlePair: idle }))
      expect(result.kind).toBe("no-visible-effect")
    }
  })

  test("the real MoM frames at FRAME scope: animated, so the grounding is already stale", () => {
    const result = CE.attribute(probe({ frameIdlePair: [ok(MOM_BEFORE), ok(MOM_AFTER)], frameAfter: ok(MOM_AFTER) }))
    if (result.kind !== "no-visible-effect") throw new Error("expected no-visible-effect")
    expect(result.frame).toEqual({ known: true, animated: true, changed: false })
    expect(result.corroboratedByFrame).toBe(true)
  })
})


describe("the delayed re-capture separates SLOW from NOTHING", () => {
  test("a late change on a STILL region is the action arriving late", () => {
    const result = CE.attribute(probe({ watchSettled: ok(REGION_CHANGED) }))
    expect(result.kind).toBe("attributed")
    if (result.kind === "attributed") expect(result.late).toBe(true)
  })

  test("🔴 a late change on an ANIMATING region is just the animation, and climbs to rung 2", () => {
    const result = CE.attribute(
      probe({ watchIdlePair: [ok(MOM_BEFORE), ok(REGION_IDLE)], watchSettled: ok(REGION_CHANGED) }),
    )
    expect(result.kind).toBe("needs-adjudication")
  })

  test("a settle capture identical to `before` confirms the negative, and says it was checked", () => {
    const result = CE.attribute(probe({ watchSettled: ok(REGION_IDLE) }))
    expect(result.kind).toBe("no-visible-effect")
    if (result.kind === "no-visible-effect") expect(result.settled).toBe(true)
  })

  test("🔴 a FAILED settle capture reads as unchecked, never as `checked and still nothing`", () => {
    const result = CE.attribute(probe({ watchSettled: bad("scrot exited 1") }))
    expect(result.kind).toBe("no-visible-effect")
    if (result.kind === "no-visible-effect") expect(result.settled).toBe(false)
  })

  test("no settle capture at all is reported as unchecked, not as checked", () => {
    const result = CE.attribute(probe())
    if (result.kind === "no-visible-effect") expect(result.settled).toBe(false)
  })
})


describe("attribution is only defined for actions that SHOULD change the screen", () => {
  test("a pointer move concludes nothing either way, and never spends an adjudication call", () => {
    for (const after of [ok(REGION_IDLE), ok(REGION_CHANGED)]) {
      const result = CE.attribute(probe({ kind: "move", watchAfter: after }))
      expect(result.kind).toBe("inconclusive")
      if (result.kind === "inconclusive") expect(result.reason).toContain("hover")
    }
  })

  test("an observation is not an action", () => {
    for (const kind of ["screenshot", "cursor"] as const) {
      const result = CE.attribute(probe({ kind }))
      expect(result.kind).toBe("inconclusive")
    }
  })

  test("an observation during which the screen moved says the coordinates are stale", () => {
    const result = CE.attribute(probe({ kind: "screenshot", watchAfter: ok(REGION_CHANGED) }))
    expect(result.kind).toBe("inconclusive")
    if (result.kind === "inconclusive") expect(result.reason).toContain("stale")
  })

  test("every input kind is answered — no hole in the ladder", () => {
    const kinds = [
      "screenshot",
      "cursor",
      "move",
      "click",
      "double_click",
      "type",
      "type_submit",
      "key",
      "scroll",
    ] as const
    for (const kind of kinds) {
      for (const after of [ok(REGION_IDLE), ok(REGION_CHANGED)]) {
        const result = CE.attribute(probe({ kind, watchAfter: after }))
        expect(result.kind).toBeDefined()
        expect(result.kind).not.toBe("capture-failed")
      }
    }
  })

  test("every non-capture-failure outcome carries the verdict it was derived from", () => {
    const cases: ReadonlyArray<CE.Input> = [
      probe(),
      probe({ watchAfter: ok(REGION_CHANGED) }),
      probe({ kind: "move" }),
      probe({ kind: "screenshot" }),
      probe({ watchIdlePair: [ok(MOM_BEFORE), ok(MOM_AFTER)], watchAfter: ok(REGION_CHANGED) }),
    ]
    const seen = new Set<string>()
    for (const input of cases) {
      const result = CE.attribute(input)
      if (result.kind === "capture-failed") throw new Error("unexpected capture failure")
      seen.add(result.kind)
      expect(result.verdict.kind).toBeDefined()
    }
    expect([...seen].sort()).toEqual(["attributed", "inconclusive", "needs-adjudication", "no-visible-effect"])
  })
})
