import { describe, expect, test } from "bun:test"
import {
  attemptLabel,
  completedRunSeconds,
  currentPhase,
  elapsedMs,
  LONG_STAGE_MS,
  longStageNote,
  phaseLabel,
  phaseLabels,
  recallNote,
  RETIRED_PHASES,
  seconds,
  turnOutcome,
  turnIsRunning,
  type TurnTiming,
} from "./turn-receipt"

describe("turn receipt", () => {
  test("🔴 no two LIVE phases share a label — a repeat in the receipt must mean a real repeat", () => {
    const live = Object.entries(phaseLabels).filter(([phase]) => !RETIRED_PHASES.has(phase))
    const labels = live.map(([, label]) => label)
    expect(new Set(labels).size, `duplicate labels in ${JSON.stringify(labels)}`).toBe(labels.length)
    for (const phase of RETIRED_PHASES) expect(Object.keys(phaseLabels), phase).toContain(phase)
  })

  test("the two snapshots a turn takes are named apart", () => {
    expect(phaseLabel("snapshot-before")).toBe("Checking your files")
    expect(phaseLabel("snapshot-after")).toBe("Checking what changed")
    expect(phaseLabel("snapshot")).toBe("Checking your files")
  })

  test("the three phases that replaced `prepare` each name their own work", () => {
    expect(phaseLabel("context-load")).toBe("Gathering the conversation")
    expect(phaseLabel("request-build")).toBe("Building the request")
    expect(phaseLabel("context-fit")).toBe("Fitting the context window")
    expect(phaseLabel("prepare")).toBe("Preparing your prompt")
  })

  test("uses friendly labels and stable seconds", () => {
    expect(phaseLabel("memory-search")).toBe("Recalling")
    expect(phaseLabel("provider-prefill")).toBe("Waiting for the model")
    expect(phaseLabel("model-recovery")).toBe("Waiting for the model to recover")
    expect(phaseLabel("capability-queue")).toBe("Waiting for a service")
    expect(phaseLabel("capability-load")).toBe("Starting a service")
    expect(phaseLabel("capability-run")).toBe("Running a service")
    expect(seconds(elapsedMs(100, 1349, 9999))).toBe("1.2s")
    expect(seconds(elapsedMs(100, undefined, 650))).toBe("0.6s")
  })

  test("normalizes every supported timestamp carrier and never formats NaN", () => {
    const start = Date.UTC(2026, 8, 8, 10, 0, 0)
    expect(seconds(elapsedMs({ epochMillis: start }, new Date(start + 1_250), start + 9_000))).toBe("1.3s")
    expect(seconds(elapsedMs(new Date(start).toISOString(), start + 500, start + 9_000))).toBe("0.5s")
    expect(elapsedMs("not-a-time", start + 500, start + 9_000)).toBeUndefined()
    expect(seconds(Number.NaN)).toBeUndefined()
  })

  test("formats a completed run across timestamp carriers, correcting skew without NaN", () => {
    const start = Date.UTC(2026, 8, 8, 10, 0, 0)
    expect(completedRunSeconds({ epochMillis: start }, new Date(start + 12_540))).toBe("12.5s")
    expect(completedRunSeconds(new Date(start).toISOString(), start - 500)).toBe("0.0s")
    expect(completedRunSeconds("not-a-time", start + 500)).toBeUndefined()
    expect(completedRunSeconds(start, Number.NaN)).toBeUndefined()
    expect(completedRunSeconds(start, undefined)).toBeUndefined()
  })

  test("takes the newest server-owned open phase as the live label", () => {
    const timing = {
      startedAt: 100,
      phases: [
        { phase: "prepare", startedAt: 100, completedAt: 120 },
        { phase: "memory-search", startedAt: 120 },
      ],
      providerAttempts: [],
    } satisfies TurnTiming
    expect(currentPhase(timing)?.phase).toBe("memory-search")
  })

  test("says nothing about a stage until it has actually run long", () => {
    expect(longStageNote("provider-prefill", 0)).toBeUndefined()
    expect(longStageNote("provider-prefill", LONG_STAGE_MS - 1)).toBeUndefined()
    expect(longStageNote("provider-prefill", LONG_STAGE_MS)).toBeTruthy()
    expect(longStageNote("provider-prefill", LONG_STAGE_MS)).toBe("Waiting for the model server...")
    expect(longStageNote("provider-prefill", LONG_STAGE_MS, { imageAttachments: 1 })).toBe(
      "The visual model is reading the attached image. Large images can take time.",
    )
    expect(longStageNote("provider-prefill", LONG_STAGE_MS, { imageAttachments: 2 })).toBe(
      "The visual model is reading the attached images. Large images can take time.",
    )
  })

  test("explains a long stage with a cause, and stays silent where it has none", () => {
    expect(longStageNote("scheduler-wait", 30_000)).toContain("Another session")
    expect(longStageNote("capability-load", 30_000)).toContain("first time")
    expect(longStageNote("model-recovery", 30_000)).toContain("selected model is unavailable")
    expect(longStageNote("compaction", 30_000)).toBeUndefined()
    expect(longStageNote("generation", 30_000)).toBeUndefined()
    expect(longStageNote("memory-rerank", 30_000)).toBeUndefined()
    expect(longStageNote("snapshot-after", 30_000)).toContain("normally quick")
    expect(longStageNote("snapshot-before", 30_000)).toContain("last snapshot")
  })

  test("leaves compaction progress to the durable transcript row", () => {
    expect(longStageNote("compaction", 30_000)).toBeUndefined()
  })

  test("no note promises progress or an ending it cannot see", () => {
    const forbidden = /almost|nearly|soon|please wait|shortly|hang on/i
    const phases = Object.keys(phaseLabels) as (keyof typeof phaseLabels)[]
    for (const phase of phases) {
      const note = longStageNote(phase, 60_000)
      if (note) expect(note).not.toMatch(forbidden)
    }
  })

  test("names retries separately from ordinary attempts", () => {
    expect(attemptLabel({ attempt: 1, dispatchedAt: 100, completedAt: 200, outcome: "retry" })).toBe(
      "Retrying after attempt 1",
    )
    expect(attemptLabel({ attempt: 2, dispatchedAt: 210, completedAt: 300, outcome: "completed" })).toBe(
      "Model attempt 2",
    )
  })
})

describe("durable turn activity", () => {
  test("a recovered turn stays open while live status reconnects", () => {
    expect(turnIsRunning(undefined, true)).toBe(true)
    expect(turnIsRunning("idle", true)).toBe(true)
    expect(turnIsRunning("busy", false)).toBe(false)
    expect(turnIsRunning("retry", false)).toBe(false)
    expect(turnIsRunning("idle", false)).toBe(false)
  })

  test("🔴 a waiting session is not running even while its execution lease is open", () => {
    expect(turnIsRunning("waiting", true)).toBe(false)
    expect(turnIsRunning("waiting", false)).toBe(false)
  })
})

describe("turnOutcome — the stand-in when an accepted exit wrote no prose", () => {
  test("absence of an accepted exit is never treated as completion", () => {
    expect(turnOutcome({ toolCount: 3 })).toBeUndefined()
    expect(turnOutcome({ toolCount: 1 })).toBeUndefined()
  })

  test("a turn that ended on exit reads as finished, not as stopped short", () => {
    expect(turnOutcome({ toolCount: 2, acceptedExit: { result: "" } })).toBe("Finished.")
  })

  test("an exit result is the answer, not cruft hidden behind a generic finish line", () => {
    expect(
      turnOutcome({
        toolCount: 125,
        acceptedExit: { result: "  Project accepted and complete.\n\n100 tests passed.  " },
      }),
    ).toBe("Project accepted and complete.\n\n100 tests passed.")
  })

  test("says nothing when the turn ran no tools", () => {
    expect(turnOutcome({ toolCount: 0 })).toBeUndefined()
    expect(turnOutcome({ toolCount: -1 })).toBeUndefined()
  })

  test("never speculates about WHY", () => {
    const line = turnOutcome({ toolCount: 4, acceptedExit: { result: "Finished." } })!
    for (const forbidden of ["error", "failed", "crash", "stuck", "probably", "may have"])
      expect(line.toLowerCase()).not.toContain(forbidden)
  })
})

describe("recallNote", () => {
  const leg = {
    retrieved: 24,
    shown: 8,
    omitted: 16,
    tokens: 612,
    protectedCount: 2,
    vector: true,
    reranked: true,
  }

  test("says what was found and what was cut", () => {
    expect(recallNote(leg)).toBe("24 looked at, 8 shown, 16 did not fit · ~612 tokens")
  })

  test("says nothing about omissions there were none of", () => {
    expect(recallNote({ ...leg, omitted: 0 })).toBe("24 looked at, 8 shown · ~612 tokens")
  })

  test("names the degradations a stopwatch cannot see", () => {
    expect(recallNote({ ...leg, vector: false })).toBe(
      "24 looked at, 8 shown, 16 did not fit · ~612 tokens · keywords only",
    )
    expect(recallNote({ ...leg, reranked: false })).toContain("ranked without the model")
    expect(recallNote({ ...leg, vector: false, reranked: false })).toContain("keywords only, ranked without the model")
  })

  test("an absent leg renders nothing — no memory, no row", () => {
    expect(recallNote(undefined)).toBeUndefined()
  })

  test("a malformed count renders as zero, never as NaN", () => {
    for (const bad of [NaN, -3, Infinity, "24", undefined, null]) {
      const line = recallNote({ ...leg, tokens: bad as unknown as number, retrieved: bad as unknown as number })!
      expect(line).not.toContain("NaN")
      expect(line).not.toContain("Infinity")
      expect(line).toContain("0 looked at")
    }
  })
})
