import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  IMPLAUSIBLE_PEAK_MB,
  MAX_SHARDS,
  MIN_VIABLE_BYTES,
  peakFor,
  peakRegressed,
  planFor as planForDemand,
  requiredBytes,
  SLACK_BYTES,
  UNPROFILED_PEAK_MB,
  unitsThatFit,
  unrecordableUnits,
  WHOLE_HEADROOM_FACTOR,
} from "./memory-plan"


const MB = 1024 ** 2
const GB = 1024 ** 3

const MEASURED = { core: 17_958, schema: 1236, "novaclaw:server": 2237, ui: 425 }

const DEAD_CORE_ENTRY = 1007

const LAPTOP_COMMIT_FREE_BYTES = 25.72 * GB

const planFor = (peakMb: number, headroomBytes: number) =>
  planForDemand(
    { commitPeakMb: peakMb, residentPeakMb: peakMb },
    { commitBytes: headroomBytes, residentBytes: headroomBytes },
  )

describe("requiredBytes — a unit's own peak, not a constant", () => {
  test("scales with the measurement and adds fixed slack", () => {
    expect(requiredBytes(1007)).toBe(Math.round(1007 * MB * WHOLE_HEADROOM_FACTOR) + SLACK_BYTES)
  })

  test("a modest unit's requirement is well under the 6 GB floor it used to face", () => {
    expect(requiredBytes(MEASURED["novaclaw:server"])).toBeLessThan(4 * GB)
    expect(requiredBytes(MEASURED["novaclaw:server"])).toBeLessThan(6 * GB)
  })
})

describe("planFor — the rungs", () => {
  test("plenty of headroom runs the unit WHOLE, which is the only canonical result", () => {
    expect(planFor(MEASURED["novaclaw:server"], 8 * GB).mode).toBe("whole")
  })

  test("exactly the requirement still runs whole — the boundary is inclusive", () => {
    const required = requiredBytes(MEASURED["novaclaw:server"])
    expect(planFor(MEASURED["novaclaw:server"], required).mode).toBe("whole")
    expect(planFor(MEASURED["novaclaw:server"], required - 1).mode).not.toBe("whole")
  })

  test("the condition that blocked a whole working day still runs a modest unit WHOLE", () => {
    expect(planFor(MEASURED.ui, 2.0 * GB).mode).toBe("whole")
  })

  test("tighter than that it SHARDS instead of refusing", () => {
    const plan = planFor(MEASURED["novaclaw:server"], 1.5 * GB)
    expect(plan.mode).toBe("sharded")
    if (plan.mode !== "sharded") throw new Error("unreachable")
    expect(plan.shards).toBeGreaterThanOrEqual(2)
    expect(plan.shards).toBeLessThanOrEqual(MAX_SHARDS)
  })

  test("below one shard's floor it REFUSES — squeezing has a bottom", () => {
    expect(planFor(MEASURED["novaclaw:server"], 400 * MB).mode).toBe("refuse")
    expect(planFor(MEASURED["novaclaw:server"], MIN_VIABLE_BYTES - 1).mode).toBe("refuse")
  })

  test("shard count is capped — past the cap, process startup is the cost", () => {
    const plan = planFor(20_000, MIN_VIABLE_BYTES)
    if (plan.mode !== "sharded") throw new Error(`expected sharded, got ${plan.mode}`)
    expect(plan.shards).toBe(MAX_SHARDS)
  })

  test("an unmeasurable host runs whole rather than inventing a number", () => {
    expect(planFor(MEASURED.core, Number.NaN).mode).toBe("whole")
  })
})

describe("core after the resident measurement — each demand meets its own wall", () => {
  const CORE_RESIDENT_MB = 4616

  test("core can plan whole when both independent walls clear their matching measurement", () => {
    const plan = planForDemand(
      { commitPeakMb: MEASURED.core, residentPeakMb: CORE_RESIDENT_MB },
      { commitBytes: LAPTOP_COMMIT_FREE_BYTES, residentBytes: 8 * GB },
    )
    expect(plan.mode).toBe("whole")
  })

  test("NEGATIVE CONTROL — swapping the walls recreates the permanent false sharding", () => {
    const correct = planForDemand(
      { commitPeakMb: MEASURED.core, residentPeakMb: CORE_RESIDENT_MB },
      { commitBytes: LAPTOP_COMMIT_FREE_BYTES, residentBytes: 8 * GB },
    )
    const crossed = planForDemand(
      { commitPeakMb: MEASURED.core, residentPeakMb: CORE_RESIDENT_MB },
      { commitBytes: 8 * GB, residentBytes: LAPTOP_COMMIT_FREE_BYTES },
    )
    expect(correct.mode).toBe("whole")
    expect(crossed.mode).toBe("sharded")
  })

  test("either real wall can independently force degradation", () => {
    const demand = { commitPeakMb: MEASURED.core, residentPeakMb: CORE_RESIDENT_MB }
    expect(planForDemand(demand, { commitBytes: 25 * GB, residentBytes: 4 * GB }).mode).toBe("sharded")
    expect(planForDemand(demand, { commitBytes: 25 * GB, residentBytes: 8 * GB }).mode).toBe("whole")
    expect(planForDemand(demand, { commitBytes: 15 * GB, residentBytes: 8 * GB }).mode).toBe("sharded")
  })

  test("the dead entry would have run core whole on a nearly empty box — the hazard, kept as a case", () => {
    expect(planFor(DEAD_CORE_ENTRY, 2 * GB).mode).toBe("whole")
    expect(planFor(MEASURED.core, 2 * GB).mode).not.toBe("whole")
  })

  test("core's entry is BELOW the discard ceiling — the instrument can record it again", () => {
    expect(MEASURED.core).toBeLessThan(IMPLAUSIBLE_PEAK_MB)
    expect(MEASURED.core).toBeGreaterThan(8192)
  })
})

describe("unrecordableUnits — a profile entry the measurement can never update", () => {
  test("the shipped profile is fully recordable", () => {
    const parsed = JSON.parse(readFileSync(join(import.meta.dir, "..", "test-baseline.json"), "utf8")) as {
      peaks: Record<string, number>
    }
    expect(unrecordableUnits(parsed.peaks)).toEqual([])
    expect(Object.keys(parsed.peaks).length).toBeGreaterThan(10)
    expect(parsed.peaks.core).toBeGreaterThan(8192)
  })

  test("an entry at or above the ceiling is NAMED, not merely counted", () => {
    expect(unrecordableUnits({ core: IMPLAUSIBLE_PEAK_MB, ui: 425 })).toEqual(["core"])
    expect(unrecordableUnits({ schema: IMPLAUSIBLE_PEAK_MB, core: IMPLAUSIBLE_PEAK_MB + 1 })).toEqual([
      "core",
      "schema",
    ])
  })

  test("the historical pairing is what it catches: 1007 was fine, 17958 under 8192 was not", () => {
    expect(unrecordableUnits({ core: DEAD_CORE_ENTRY }, 8192)).toEqual([])
    expect(unrecordableUnits({ core: MEASURED.core }, 8192)).toEqual(["core"])
  })
})

describe("peakFor — an unprofiled unit is assumed expensive", () => {
  test("uses the measurement when there is one", () => {
    expect(peakFor(MEASURED, "core")).toBe(17_958)
  })

  test("falls back to the generous default, never to zero", () => {
    expect(peakFor(MEASURED, "brand-new-unit")).toBe(UNPROFILED_PEAK_MB)
    expect(peakFor({}, "anything")).toBeGreaterThan(0)
  })
})

describe("unitsThatFit — the actionable half of a refusal", () => {
  test("names the units that would still run right now", () => {
    const headroom = { commitBytes: 2.2 * GB, residentBytes: 2.2 * GB }
    const fits = unitsThatFit(MEASURED, {}, ["core", "ui", "novaclaw:server"], headroom)
    expect(fits).toEqual(["ui"])
  })

  test("returns nothing when nothing fits, rather than a misleading suggestion", () => {
    const headroom = { commitBytes: 100 * MB, residentBytes: 100 * MB }
    expect(unitsThatFit(MEASURED, {}, ["core", "ui"], headroom)).toEqual([])
  })
})

describe("peakRegressed — reported, and deliberately hard to trip", () => {
  test("ordinary run-to-run variance is not a regression", () => {
    expect(peakRegressed(2237, 1353)).toBe(false)
    expect(peakRegressed(1353, 2237)).toBe(false)
  })

  test("a genuine jump is — and the one it missed for four gates is the case", () => {
    expect(peakRegressed(DEAD_CORE_ENTRY, MEASURED.core)).toBe(true)
  })
})
