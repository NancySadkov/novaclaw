import { describe, expect, test } from "bun:test"
import { StallTaxonomy } from "@novaclaw/core/observability/stall-taxonomy"
import { recoveryLabel, stallDetail, stallRows, stallSummary, stallWindowLabel } from "./debug-stalls"
import type { StallTaxonomySnapshot } from "@/utils/stall-taxonomy-api"

const snapshot = (over: Partial<StallTaxonomySnapshot> = {}): StallTaxonomySnapshot => ({
  startedAt: Date.UTC(2026, 9, 5, 4, 12),
  now: Date.UTC(2026, 9, 5, 4, 46),
  total: 0,
  failures: [],
  recoveries: [],
  recent: [],
  ...over,
})

describe("the Stalls tab's presentation", () => {
  test("an empty reading is not a zero dressed as a measurement", () => {
    expect(stallSummary(snapshot())).toBe("No drain failures recorded since this instance started.")
    expect(stallRows(snapshot())).toEqual([])
    expect(stallSummary(snapshot({ total: 1 }))).toBe("1 drain failure since this instance started.")
  })

  test("the window names the start and the time it is actually for", () => {
    const label = stallWindowLabel(snapshot(), snapshot().now)
    expect(label).toMatch(/^since /)
    expect(label).toContain("34 min")
  })

  test("rows carry each cause's share, and the most frequent leads", () => {
    const rows = stallRows(
      snapshot({
        total: 10,
        failures: [
          { kind: "b", latest: "b", count: 2, lastAt: 2 },
          { kind: "a", latest: "a", count: 8, lastAt: 1 },
        ],
      }),
    )
    expect(rows.map((row) => row.kind)).toEqual(["a", "b"])
    expect(rows[0]!.share).toBe(80)
    expect(rows[1]!.share).toBe(20)
  })

  test("a recovery this tab does not know is shown by its own name, never hidden", () => {
    expect(recoveryLabel("session.lease.stale.recovered")).toBe("Reclaimed a lease whose owner had died")
    expect(recoveryLabel("session.interrupted.resumed")).toBe("Resumed a turn interrupted by process loss")
    expect(recoveryLabel("session.stuck.escalated")).toBe("session.stuck.escalated")
  })

  test("a very long cause is trimmed rather than pushing the table out of shape", () => {
    expect(stallDetail("x".repeat(400)).length).toBe(220)
    expect(stallDetail("short")).toBe("short")
  })
})

describe("a held request is a stall the Stalls tab shows", () => {
  test("both classes count as stalls and are monitored always", () => {
    for (const kind of ["provider-first-event-slow", "provider-no-first-event"])
      expect(StallTaxonomy.classify(kind)).toEqual({ kind, severity: "stall", monitoring: "always" })
  })

  test("their rows fold the numbers, so every occurrence is one line", () => {
    const slow = StallTaxonomy.kindOf(
      "provider.example/deepseek-v4-flash-vision-exp produced no reply for 48000 ms before its first token",
    )
    const slower = StallTaxonomy.kindOf(
      "provider.example/deepseek-v4-flash-vision-exp produced no reply for 61000 ms before its first token",
    )
    expect(slow).toBe(slower)
    expect(slow).toContain("produced no reply for N ms before its first token")

    const cut = StallTaxonomy.kindOf(
      "provider.example/deepseek-v4-flash-vision-exp accepted the request and produced no first event (Timeout)",
    )
    expect(cut).toContain("accepted the request and produced no first event")
    expect(cut).toContain("(…)")
  })
})
