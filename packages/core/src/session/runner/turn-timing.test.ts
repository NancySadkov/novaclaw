import { describe, expect, test } from "bun:test"
import { TurnTiming } from "./turn-timing"

describe("TurnTiming", () => {
  test("retains ordered phases and every provider retry", () => {
    let now = 100
    const timing = TurnTiming.make(() => now)
    timing.start("prepare")
    now = 120
    timing.end("prepare")
    timing.queued()
    now = 130
    timing.admitted()
    timing.attemptStarted(1)
    now = 150
    timing.attemptSettled(1, "retry")
    now = 160
    timing.attemptStarted(2)
    now = 190
    timing.firstToken()
    now = 220
    timing.attemptSettled(2, "completed")

    expect(timing.snapshot()).toEqual({
      startedAt: 100,
      completedAt: 220,
      phases: [
        { phase: "prepare", startedAt: 100, completedAt: 120 },
        { phase: "scheduler-wait", startedAt: 120, completedAt: 130 },
        { phase: "provider-prefill", startedAt: 130, completedAt: 150 },
        { phase: "provider-prefill", startedAt: 160, completedAt: 190 },
        { phase: "generation", startedAt: 190, completedAt: 220 },
      ],
      providerAttempts: [
        { attempt: 1, dispatchedAt: 130, completedAt: 150, outcome: "retry" },
        { attempt: 2, dispatchedAt: 160, firstTokenAt: 190, completedAt: 220, outcome: "completed" },
      ],
    })
  })

  test("prefillMs sums ONLY prompt processing — the phase a device slice must not charge", () => {
    let now = 100
    const timing = TurnTiming.make(() => now)
    timing.attemptStarted(1)
    now = 150
    timing.attemptSettled(1, "retry")
    now = 160
    timing.attemptStarted(2)
    now = 190
    timing.firstToken()
    now = 220
    timing.attemptSettled(2, "completed")
    expect(TurnTiming.prefillMs(timing.snapshot())).toBe(80)

    const open = TurnTiming.make(() => 500)
    open.attemptStarted(1)
    expect(TurnTiming.prefillMs(open.live())).toBe(0)
  })

  test("leaves an active phase explicitly open in a live snapshot", () => {
    const timing = TurnTiming.make(() => 10)
    timing.start("memory-search")
    expect(timing.live()).toEqual({
      startedAt: 10,
      phases: [{ phase: "memory-search", startedAt: 10 }],
      providerAttempts: [],
    })
  })

  test("closes the exact span when parallel work shares a phase", () => {
    let now = 10
    const timing = TurnTiming.make(() => now)
    const closeFirst = timing.begin("capability-run")
    now = 20
    const closeSecond = timing.begin("capability-run")
    now = 30
    closeFirst()
    now = 40
    closeSecond()

    expect(timing.snapshot().phases).toEqual([
      { phase: "capability-run", startedAt: 10, completedAt: 30 },
      { phase: "capability-run", startedAt: 20, completedAt: 40 },
    ])
  })

  test("nests repository detail under the active snapshot without changing its top-level phase", () => {
    let now = 10
    const timing = TurnTiming.make(() => now)
    timing.detailStart("status")
    timing.start("snapshot")
    timing.detailStart("repository")
    now = 20
    timing.detailEnd("repository")
    timing.detailStart("status")
    now = 30
    timing.detailEnd("status")
    timing.end("snapshot")

    expect(timing.snapshot().phases).toEqual([
      {
        phase: "snapshot",
        startedAt: 10,
        completedAt: 30,
        details: [
          { phase: "repository", startedAt: 10, completedAt: 20 },
          { phase: "status", startedAt: 20, completedAt: 30 },
        ],
      },
    ])
  })

  test("end() hands back the closed record, WITH its sub-timings", () => {
    let now = 10
    const timing = TurnTiming.make(() => now)
    timing.start("snapshot-after")
    timing.detailStart("status")
    now = 40
    timing.detailEnd("status")
    timing.detailStart("hash")
    now = 50
    timing.detailEnd("hash")
    now = 60
    const closed = timing.end("snapshot-after")

    expect(closed).toEqual({
      phase: "snapshot-after",
      startedAt: 10,
      completedAt: 60,
      details: [
        { phase: "status", startedAt: 10, completedAt: 40 },
        { phase: "hash", startedAt: 40, completedAt: 50 },
      ],
    })
  })

  test("end() on a phase that was never open returns undefined rather than inventing one", () => {
    const timing = TurnTiming.make(() => 100)
    expect(timing.end("compaction")).toBeUndefined()
    expect(timing.snapshot().phases).toEqual([])
  })

  test("end() closes the NEWEST of several open records of one phase", () => {
    let now = 10
    const timing = TurnTiming.make(() => now)
    timing.start("capability-run")
    now = 20
    timing.start("capability-run")
    now = 35
    expect(timing.end("capability-run")).toEqual({ phase: "capability-run", startedAt: 20, completedAt: 35 })
    now = 50
    expect(timing.end("capability-run")).toEqual({ phase: "capability-run", startedAt: 10, completedAt: 50 })
  })
})

describe("discard — a stage that ran and did nothing", () => {
  test("withdraws the phase entirely, so the receipt cannot claim it happened", () => {
    const timing = TurnTiming.make(() => 100)
    timing.start("context-load")
    timing.end("context-load")
    timing.start("compaction")
    timing.discard("compaction")
    expect(timing.snapshot().phases.map((phase) => phase.phase)).toEqual(["context-load"])
  })

  test("keeps later open phases pointing at their own records", () => {
    const timing = TurnTiming.make(() => 100)
    timing.start("compaction")
    timing.start("provider-setup")
    timing.discard("compaction")
    timing.end("provider-setup")
    const phases = timing.snapshot().phases
    expect(phases.map((phase) => phase.phase)).toEqual(["provider-setup"])
    expect(phases[0]!.completedAt).toBeDefined()
  })

  test("discarding an unopened phase is a no-op, not a corruption", () => {
    const timing = TurnTiming.make(() => 100)
    timing.start("context-load")
    timing.discard("compaction")
    timing.end("context-load")
    expect(timing.snapshot().phases.map((phase) => phase.phase)).toEqual(["context-load"])
  })

  test("annotate stamps the NEWEST record for a phase, so a second recall cannot be credited to the first", () => {
    let now = 100
    const timing = TurnTiming.make(() => now)
    const leg = {
      retrieved: 16,
      shown: 3,
      omitted: 13,
      tokens: 120,
      protectedCount: 1,
      vector: true,
      reranked: false,
    }
    timing.start("memory-search")
    now = 140
    timing.end("memory-search")
    timing.annotate("memory-search", { ...leg, retrieved: 8, shown: 1, omitted: 7 })
    timing.start("memory-search")
    now = 190
    timing.end("memory-search")
    timing.annotate("memory-search", leg)
    const phases = timing.snapshot().phases
    expect(phases.map((phase) => phase.phase)).toEqual(["memory-search", "memory-search"])
    expect(phases[0]!.recall?.retrieved).toBe(8)
    expect(phases[1]!.recall).toEqual(leg)
  })

  test("annotate on a phase that never ran records nothing — no memory, no phantom row", () => {
    const timing = TurnTiming.make(() => 100)
    timing.start("context-load")
    timing.end("context-load")
    timing.annotate("memory-search", {
      retrieved: 0,
      shown: 0,
      omitted: 0,
      tokens: 0,
      protectedCount: 0,
      vector: false,
      reranked: false,
    })
    const phases = timing.snapshot().phases
    expect(phases.map((phase) => phase.phase)).toEqual(["context-load"])
    expect(phases[0]!.recall).toBeUndefined()
  })
})

describe("the first-event sample", () => {
  test("🔴 a retried attempt is measured from ITS dispatch, never from the grant", () => {
    let now = 100
    const timing = TurnTiming.make(() => now)
    timing.attemptStarted(1)
    now = 150
    timing.attemptSettled(1, "retry")
    now = 160
    timing.attemptStarted(2)
    now = 190
    expect(timing.firstToken()).toBe(30)
  })

  test("only the first token of an attempt answers; later ones answer nothing", () => {
    let now = 10
    const timing = TurnTiming.make(() => now)
    timing.attemptStarted(1)
    now = 40
    expect(timing.firstToken()).toBe(30)
    now = 900
    expect(timing.firstToken()).toBeUndefined()
  })

  test("each retry gets its own sample, so one turn can teach several", () => {
    let now = 0
    const timing = TurnTiming.make(() => now)
    timing.attemptStarted(1)
    now = 5
    expect(timing.firstToken()).toBe(5)
    now = 100
    timing.attemptSettled(1, "retry")
    timing.attemptStarted(2)
    now = 107
    expect(timing.firstToken()).toBe(7)
  })
})

describe("the prefill that has not closed", () => {
  test("🔴 prefillMsAt counts the open prefill; prefillMs deliberately does not", () => {
    const timing = TurnTiming.make(() => 100)
    timing.attemptStarted(1)
    expect(TurnTiming.prefillMs(timing.live())).toBe(0)
    expect(TurnTiming.prefillMsAt(timing.live(), 40_100)).toBe(40_000)
  })

  test("a CLOSED prefill reads the same either way: the clock argument is ignored", () => {
    let now = 1_000
    const timing = TurnTiming.make(() => now)
    timing.attemptStarted(1)
    now = 41_000
    timing.attemptSettled(1, "retry")
    expect(TurnTiming.prefillMs(timing.live())).toBe(40_000)
    expect(TurnTiming.prefillMsAt(timing.live(), 999_999)).toBe(40_000)
  })
})

