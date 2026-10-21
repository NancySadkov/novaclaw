import { describe, expect, test } from "bun:test"
import {
  buildRow,
  buildRows,
  classifyPeak,
  CONTAMINATED_FOREIGN_MB,
  CONTAMINATED_HOST_COMMIT_PCT,
  format,
  regressionVerdict,
  scopeLabel,
  seriesPath,
  type Observation,
} from "./peak-series"


const PROFILE = { core: 1007, "novaclaw:server": 2133 }
const RUN = "2026-08-07T12:00:00.000Z"

const unit = (over: Partial<Observation> = {}): Observation => ({
  name: "core",
  kind: "test",
  ok: true,
  ms: 190_000,
  peakMb: 1200,
  ...over,
})

describe("peak series rows", () => {
  test("the delta is numeric in both forms, and both agree with the profile", () => {
    const row = buildRow(RUN, "default", unit({ peakMb: 1500, workingSetMb: 640 }), PROFILE)
    expect(row.profileMb).toBe(1007)
    expect(row.peakMb).toBe(1500)
    expect(row.deltaMb).toBe(493)
    expect(row.ratio).toBe(1.49)
    expect(row.regressed).toBe(false)
    expect(row.workingSetMb).toBe(640)
  })

  test("🔴 the recorded verdict is the one the run PRINTED — the `core 7755` case", () => {
    const row = buildRow(RUN, "default", unit({ peakMb: 7755 }), PROFILE)
    expect(row.regressed).toBe(true)
    expect(row.deltaMb).toBe(6748)
    expect(row.ratio).toBe(7.701)
  })

  test("a unit absent from the profile carries a peak and NO derived fields", () => {
    const row = buildRow(RUN, "default", unit({ name: "novaclaw:fixture", peakMb: 874 }), PROFILE)
    expect(row.peakMb).toBe(874)
    expect(row.profileMb).toBeNull()
    expect(row.deltaMb).toBeNull()
    expect(row.ratio).toBeNull()
    expect(row.regressed).toBeNull()
  })

  test("an unmeasured peak is a row with nulls, not a missing row", () => {
    const row = buildRow(RUN, "default", unit({ peakMb: undefined, ok: false }), PROFILE)
    expect(row.peakMb).toBeNull()
    expect(row.profileMb).toBe(1007)
    expect(row.deltaMb).toBeNull()
    expect(row.ok).toBe(false)
  })

  test("one or two owning ticks retain the sample but withhold the peak", () => {
    for (const ownTicks of [1, 2]) {
      const row = buildRow(
        RUN,
        "default",
        unit({ peakMb: 700, sampledMb: 700, ownTicks, peakStatus: "measured" }),
        PROFILE,
      )
      expect(row.peakStatus).toBe("unsampled")
      expect(row.peakMb).toBeNull()
      expect(row.sampledMb).toBe(700)
      expect(row.deltaMb).toBeNull()
      expect(row.ratio).toBeNull()
      expect(row.regressed).toBeNull()
    }
  })

  test("three owning ticks admit a peak, while a discard outranks thin sampling", () => {
    expect(classifyPeak(3, true, false)).toBe("measured")
    expect(classifyPeak(2, true, false)).toBe("unsampled")
    expect(classifyPeak(1, false, true)).toBe("discarded")
  })

  test("🔴 comparability is all-or-nothing across the derived fields", () => {
    const cases: ReadonlyArray<Observation> = [
      unit({ peakMb: 1200 }),
      unit({ peakMb: undefined }),
      unit({ name: "not-profiled" }),
      unit({ name: "not-profiled", peakMb: undefined }),
      unit({ peakMb: Number.NaN }),
    ]
    for (const observation of cases) {
      const row = buildRow(RUN, "default", observation, PROFILE)
      const derived = [row.deltaMb, row.ratio, row.regressed]
      const nulls = derived.filter((value) => value === null).length
      expect(nulls === 0 || nulls === derived.length).toBe(true)
      expect(nulls === derived.length).toBe(row.peakMb === null || row.profileMb === null)
    }
  })

  test("a non-positive profile entry is treated as absent, never divided by", () => {
    const row = buildRow(RUN, "default", unit(), { core: 0 })
    expect(row.profileMb).toBeNull()
    expect(row.ratio).toBeNull()
  })

  test("a sharded run records its shard count; a whole run records 1", () => {
    expect(buildRow(RUN, "default", unit({ shards: 4 }), PROFILE).shards).toBe(4)
    expect(buildRow(RUN, "default", unit(), PROFILE).shards).toBe(1)
  })

  test("🔴 a scoped run is distinguishable from a full one", () => {
    expect(scopeLabel(false, undefined)).toBe("default")
    expect(scopeLabel(true, undefined)).toBe("full")
    expect(scopeLabel(false, "schema")).toBe("only=schema")
    expect(scopeLabel(true, "core")).toBe("only=core")
    expect(new Set([scopeLabel(false, undefined), scopeLabel(true, undefined), scopeLabel(false, "core")]).size).toBe(3)
  })

  test("typecheck units are not emitted — they are never sampled, so they carry no information", () => {
    const rows = buildRows(
      RUN,
      "default",
      [unit(), { name: "typecheck:core", kind: "typecheck", ok: true, ms: 8000 }, unit({ name: "schema" })],
      PROFILE,
    )
    expect(rows.map((r) => r.unit)).toEqual(["core", "schema"])
  })

  test("every row of one invocation shares the run stamp, so a run is one grep", () => {
    const rows = buildRows(RUN, "full", [unit(), unit({ name: "schema", peakMb: 700 })], PROFILE)
    expect(new Set(rows.map((r) => r.run))).toEqual(new Set([RUN]))
    expect(new Set(rows.map((r) => r.scope))).toEqual(new Set(["full"]))
  })

  test("JSONL: one parseable object per line, trailing newline so `>>` stays well-formed", () => {
    const rows = buildRows(RUN, "default", [unit(), unit({ name: "schema", peakMb: 700 })], PROFILE)
    const text = format(rows)
    expect(text.endsWith("\n")).toBe(true)
    const lines = text.split("\n").filter(Boolean)
    expect(lines.length).toBe(2)
    expect(lines.map((line) => JSON.parse(line))).toEqual(rows.map((row) => JSON.parse(JSON.stringify(row))))
    const weird = format([buildRow(RUN, "default", unit({ name: "a\nb" }), PROFILE)])
    expect(weird.split("\n").filter(Boolean).length).toBe(1)
  })

  test("format of nothing is still well-formed input for a reader", () => {
    expect(format([]).trim()).toBe("")
  })

  test("🔴 the series lands under tmp/, which the app repo gitignores", () => {
    const path = seriesPath("/repo").replaceAll("\\", "/")
    expect(path).toBe("/repo/tmp/peak-series.jsonl")
  })
})

describe("hostCommitPct — recording what the BOX was doing", () => {
  test("a reading is carried onto the row", () => {
    expect(buildRow(RUN, "default", unit({ peakMb: 1500, hostCommitPct: 82 }), PROFILE).hostCommitPct).toBe(82)
  })

  test("🔴 an ABSENT reading is null, never 0 — 0% is a claim about an idle machine", () => {
    expect(buildRow(RUN, "default", unit({ peakMb: 1500 }), PROFILE).hostCommitPct).toBeNull()
  })

  test("a genuine 0 survives, so the null above means absent and nothing else", () => {
    expect(buildRow(RUN, "default", unit({ peakMb: 1500, hostCommitPct: 0 }), PROFILE).hostCommitPct).toBe(0)
  })
})

describe("regressionVerdict — armed, with the withholding branch", () => {
  const row = (over: Partial<ReturnType<typeof buildRow>>) => ({
    ...buildRow(RUN, "default", unit({ peakMb: 7755 }), PROFILE),
    ...over,
  })

  test("a clean regressed sample is REGRESSED — this is the arming", () => {
    const verdict = regressionVerdict(row({ hostCommitPct: 52, foreignMb: 40 }))
    expect(verdict.verdict).toBe("regressed")
    expect(verdict.reason).toBe("")
  })

  test("a non-regressed row is clean whatever the host was doing", () => {
    const quiet = buildRow(RUN, "default", unit({ peakMb: 1200 }), PROFILE)
    expect(regressionVerdict({ ...quiet, hostCommitPct: 99, foreignMb: 90_000 }).verdict).toBe("clean")
  })

  test("host commit at or above the line withholds, and one point below it does not", () => {
    expect(regressionVerdict(row({ hostCommitPct: CONTAMINATED_HOST_COMMIT_PCT })).verdict).toBe("withheld")
    expect(regressionVerdict(row({ hostCommitPct: CONTAMINATED_HOST_COMMIT_PCT - 1, foreignMb: 10 })).verdict).toBe(
      "regressed",
    )
    expect(regressionVerdict(row({ hostCommitPct: 80, foreignMb: 10 })).verdict).toBe("regressed")
  })

  test("heavy foreign memory withholds, and the reason NAMES the number", () => {
    const verdict = regressionVerdict(row({ hostCommitPct: 60, foreignMb: 6800, peakMb: 6000 }))
    expect(verdict.verdict).toBe("withheld")
    expect(verdict.reason).toContain("6800")
  })

  test("🔴 the HARNESS's own shim is not contamination", () => {
    expect(regressionVerdict(row({ hostCommitPct: 52, foreignMb: 1230, peakMb: 836 })).verdict).toBe("regressed")
    expect(regressionVerdict(row({ hostCommitPct: 52, foreignMb: CONTAMINATED_FOREIGN_MB - 1 })).verdict).toBe(
      "regressed",
    )
    expect(regressionVerdict(row({ hostCommitPct: 52, foreignMb: CONTAMINATED_FOREIGN_MB })).verdict).toBe("withheld")
  })

  test("missing signals do NOT withhold — absent is not contaminated", () => {
    expect(regressionVerdict(row({ hostCommitPct: null, foreignMb: null })).verdict).toBe("regressed")
  })
})

describe("a concurrent window measures the POOL, not the unit", () => {
  test("🔴 `overlapped` outranks `discarded` — a pool of two easily sums past the 32 GB ceiling", () => {
    expect(classifyPeak(500, false, true, true)).toBe("concurrent")
    expect(classifyPeak(500, true, false, true)).toBe("concurrent")
    expect(classifyPeak(500, true, false, false)).toBe("measured")
  })

  test("🔴 a concurrent row withholds `peakMb`, so nothing here can be promoted into the profile", () => {
    const row = buildRow(RUN, "full", unit({ peakMb: 21_000, sampledMb: 21_000, peakStatus: "concurrent" }), PROFILE)
    expect(row.peakStatus).toBe("concurrent")
    expect(row.peakMb).toBeNull()
    expect(row.sampledMb).toBe(21_000)
    expect(row.ratio).toBeNull()
    expect(row.regressed).toBeNull()
    expect(regressionVerdict(row).verdict).toBe("clean")
  })
})

describe("a sharded window measures the unit PLUS the previous shard", () => {
  test("🔴 the ratchet cannot fire on a split run — the false red this closes", () => {
    const row = buildRow(
      RUN,
      "default",
      unit({ peakMb: 17_833, sampledMb: 17_833, shards: 4, hostCommitPct: 80, foreignMb: 1_230, ownTicks: 500 }),
      { core: 10_822 },
    )
    expect(row.peakStatus).toBe("sharded")
    expect(row.peakMb).toBeNull()
    expect(row.regressed).toBeNull()
    expect(regressionVerdict(row).verdict).toBe("clean")
  })

  test("NEGATIVE CONTROL — the identical reading from a WHOLE run still fires", () => {
    const row = buildRow(
      RUN,
      "default",
      unit({ peakMb: 17_833, sampledMb: 17_833, hostCommitPct: 80, foreignMb: 1_230, ownTicks: 500 }),
      { core: 10_822 },
    )
    expect(row.peakStatus).toBe("measured")
    expect(row.peakMb).toBe(17_833)
    expect(row.regressed).toBe(true)
    expect(regressionVerdict(row).verdict).toBe("regressed")
  })

  test("🔴 the reading is KEPT — withheld from `peakMb`, never thrown away", () => {
    const row = buildRow(RUN, "default", unit({ peakMb: 17_833, sampledMb: 17_833, shards: 4 }), PROFILE)
    expect(row.sampledMb).toBe(17_833)
    expect(row.shards).toBe(4)
    expect(row.deltaMb).toBeNull()
    expect(row.ratio).toBeNull()
  })

  test("🔴 the guarantee is the MODULE's, not its caller's", () => {
    const row = buildRow(RUN, "default", unit({ peakMb: 17_833, shards: 4, peakStatus: "measured" }), PROFILE)
    expect(row.peakMb).toBeNull()
    expect(row.peakStatus).toBe("sharded")
  })

  test("classifyPeak: a split run outranks `discarded`, and `concurrent` outranks it", () => {
    expect(classifyPeak(500, false, true, false, 4)).toBe("sharded")
    expect(classifyPeak(500, true, false, false, 4)).toBe("sharded")
    expect(classifyPeak(500, true, false, true, 4)).toBe("concurrent")
    expect(classifyPeak(500, true, false, false, 1)).toBe("measured")
    expect(classifyPeak(500, true, false, false, undefined)).toBe("measured")
    expect(classifyPeak(500, true, false)).toBe("measured")
  })
})

describe("a capped window measures the CEILING, not the unit", () => {
  test("🔴 the kill outranks every other reading — including `concurrent`", () => {
    expect(classifyPeak(500, true, false, true, 1, true)).toBe("capped")
    expect(classifyPeak(500, false, true, false, 4, true)).toBe("capped")
    expect(classifyPeak(500, true, false, false, 1, true)).toBe("capped")
    expect(classifyPeak(500, true, false, false, 1, false)).toBe("measured")
    expect(classifyPeak(500, true, false)).toBe("measured")
  })

  test("🔴 a capped row withholds `peakMb` but keeps the reading", () => {
    const row = buildRow(
      RUN,
      "default",
      unit({ peakMb: 21_000, sampledMb: 21_000, peakStatus: "capped", ownTicks: 500 }),
      { core: 10_822 },
    )
    expect(row.peakStatus).toBe("capped")
    expect(row.peakMb).toBeNull()
    expect(row.sampledMb).toBe(21_000)
    expect(row.ratio).toBeNull()
    expect(row.regressed).toBeNull()
    expect(regressionVerdict(row).verdict).toBe("clean")
  })

  test("NEGATIVE CONTROL — the identical reading UNKILLED still fires", () => {
    const row = buildRow(
      RUN,
      "default",
      unit({ peakMb: 21_000, sampledMb: 21_000, peakStatus: "measured", ownTicks: 500 }),
      { core: 10_822 },
    )
    expect(row.peakStatus).toBe("measured")
    expect(row.peakMb).toBe(21_000)
    expect(row.regressed).toBe(true)
    expect(regressionVerdict(row).verdict).toBe("regressed")
  })
})
