import { describe, expect, test } from "bun:test"
import { ComputerVerify as CV } from "./verify"

const obs = (kind: Parameters<typeof CV.expectationFor>[0], before: string, after: string, animated?: boolean) =>
  ({ kind, before, after, ...(animated === undefined ? {} : { animated }) }) satisfies CV.Observation

describe("the autolock signature: a clean command that changed nothing", () => {
  test("a click that leaves the screen identical is reported, not passed over", () => {
    const verdict = CV.judge(obs("click", "sha:aaa", "sha:aaa"))
    expect(verdict.ok).toBe(false)
    if (verdict.ok) return
    expect(verdict.kind).toBe("no-visible-effect")
  })

  test("the advice names the measured cause and says re-ground, not retry", () => {
    const verdict = CV.judge(obs("click", "a", "a"))
    if (verdict.ok) return
    expect(verdict.advice).toContain("autolock")
    expect(verdict.advice).toContain("re-ground")
  })

  test("every input action gets the same scrutiny", () => {
    for (const kind of ["click", "double_click", "type", "type_submit", "key", "scroll"] as const)
      expect(CV.judge(obs(kind, "x", "x")).ok).toBe(false)
  })

  test("and a visible effect on a STILL screen is the positive signal", () => {
    for (const kind of ["click", "double_click", "type", "type_submit", "key", "scroll"] as const) {
      const verdict = CV.judge(obs(kind, "before", "after"))
      expect(verdict.ok).toBe(true)
      if (verdict.ok) expect(verdict.kind).toBe("changed")
    }
  })
})

describe("an observation that changes the screen means something ELSE is driving it", () => {
  test("a screenshot or cursor read should leave the screen alone", () => {
    for (const kind of ["screenshot", "cursor"] as const) {
      const verdict = CV.judge(obs(kind, "same", "same"))
      expect(verdict.ok).toBe(true)
      if (verdict.ok) expect(verdict.kind).toBe("stable")
    }
  })

  test("if it moved anyway, say so — every grounded coordinate is now stale", () => {
    const verdict = CV.judge(obs("screenshot", "frame-1", "frame-2"))
    expect(verdict.ok).toBe(false)
    if (verdict.ok) return
    expect(verdict.kind).toBe("changed-while-observing")
    expect(verdict.advice).toContain("stale")
  })
})

describe("a move concludes nothing, on purpose", () => {
  test("hover states legitimately change pixels — and legitimately do not", () => {
    for (const [b, a] of [
      ["x", "x"],
      ["x", "y"],
    ] as const) {
      const verdict = CV.judge(obs("move", b, a))
      expect(verdict.ok).toBe(true)
      if (verdict.ok) expect(verdict.kind).toBe("inconclusive")
    }
  })
})

describe("the expectation table is complete and deliberate", () => {
  test("every action kind has an expectation — no silent hole in the switch", () => {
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
    for (const kind of kinds) expect(CV.expectationFor(kind)).toBeDefined()
  })

  test("🔴 inputs are `should-change`, never `must-change`", () => {
    expect(CV.expectationFor("click")).toBe("should-change")
    expect(CV.expectationFor("type")).toBe("should-change")
    expect(CV.expectationFor("type_submit")).toBe("should-change")
  })

  test("observations are the only `must-not-change` kinds", () => {
    expect(CV.expectationFor("screenshot")).toBe("must-not-change")
    expect(CV.expectationFor("cursor")).toBe("must-not-change")
    expect(CV.expectationFor("move")).toBe("may-change")
  })
})

describe("a changed screen proves nothing when the screen animates itself", () => {
  const BEFORE = "6e52faf7b57c62d6"
  const AFTER = "aa5a00ee55c3bb6f"

  test("the real failed click: DIFFERENT digests, and it must not be read as success", () => {
    expect(BEFORE).not.toBe(AFTER)
    const verdict = CV.judge(obs("click", BEFORE, AFTER, true))
    expect(verdict.ok).toBe(true)
    if (verdict.ok) expect(verdict.kind).toBe("inconclusive")
  })

  test("without the flag the same frames read as `changed` — which is why measuring matters", () => {
    const verdict = CV.judge(obs("click", BEFORE, AFTER))
    if (verdict.ok) expect(verdict.kind).toBe("changed")
  })

  test("an UNCHANGED screen still convicts, and animation makes it stronger", () => {
    const verdict = CV.judge(obs("click", "same", "same", true))
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.kind).toBe("no-visible-effect")
  })

  test("and an animated screen is not accused of drifting during an observation", () => {
    const verdict = CV.judge(obs("screenshot", "f1", "f2", true))
    expect(verdict.ok).toBe(true)
    if (verdict.ok) expect(verdict.kind).toBe("inconclusive")
  })
})

describe("sampled() derives `animated` so it cannot disagree with what was compared", () => {
  test("a still region gives a verdict where the whole frame gave `inconclusive`", () => {
    const verdict = CV.judge(CV.sampled({ kind: "click", idle: ["r1", "r1"], after: "r2" }))
    expect(verdict.ok).toBe(true)
    if (verdict.ok) expect(verdict.kind).toBe("changed")
  })

  test("a region that moves on its own still refuses to confirm", () => {
    const verdict = CV.judge(CV.sampled({ kind: "click", idle: ["r1", "r2"], after: "r3" }))
    expect(verdict.ok).toBe(true)
    if (verdict.ok) expect(verdict.kind).toBe("inconclusive")
  })

  test("🔴 an unchanged region still convicts, whether or not it animates", () => {
    for (const idle of [
      ["r1", "r1"],
      ["r1", "r2"],
    ] as const) {
      const verdict = CV.judge(CV.sampled({ kind: "click", idle: [idle[0], "same"], after: "same" }))
      expect(verdict.ok).toBe(false)
      if (!verdict.ok) expect(verdict.kind).toBe("no-visible-effect")
    }
  })

  test("the SECOND idle capture is `before`, not the first", () => {
    expect(CV.sampled({ kind: "click", idle: ["old", "fresh"], after: "x" }).before).toBe("fresh")
  })

  test("identical idle captures mean not-animated, differing ones mean animated", () => {
    expect(CV.sampled({ kind: "click", idle: ["a", "a"], after: "b" }).animated).toBe(false)
    expect(CV.sampled({ kind: "click", idle: ["a", "b"], after: "c" }).animated).toBe(true)
  })

  test("the kind is carried through, so observations keep their own expectation", () => {
    const verdict = CV.judge(CV.sampled({ kind: "screenshot", idle: ["a", "a"], after: "a" }))
    expect(verdict.ok).toBe(true)
    if (verdict.ok) expect(verdict.kind).toBe("stable")
  })
})
