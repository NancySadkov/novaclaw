import { describe, expect, test } from "bun:test"
import { kindOf, recordFailure, recordRecovery, reset, snapshot } from "./stall-taxonomy"

const CAUSE_241 = "session worker stopped responding for 241 seconds (maximum 240 seconds); its event loop was wedged or blocked"
const CAUSE_601 = "session worker stopped responding for 601 seconds (maximum 600 seconds); its event loop was wedged or blocked"

describe("the stall taxonomy", () => {
  test("the real causes fold into the kinds a person reads", () => {
    expect(kindOf("session worker protocol error: worker RPC failed")).toBe(
      "session worker protocol error: worker RPC failed",
    )
    expect(kindOf(CAUSE_241)).toBe(
      "session worker stopped responding for N seconds (…); its event loop was wedged or blocked",
    )
    expect(kindOf("worker-failure: Failed to execute statement")).toBe("worker-failure: Failed to execute statement")
    expect(
      kindOf(
        "worker-failure: Another NovaClaw is already using this database file (C:/Users/nangl/.local/share/novaclaw/novaclaw.db).",
      ),
    ).toBe("worker-failure: Another NovaClaw is already using this database file (…).")
    expect(kindOf("the model generated no tokens for 801 seconds while the session was working")).toBe(
      "the model generated no tokens for N seconds while the session was working",
    )
    expect(kindOf("session worker exceeded its memory limit (2550 MiB committed; 2012 MiB allowed)")).toBe(
      "session worker exceeded its memory limit (…)",
    )
  })

  test("the two numbers a bound change produces are ONE row", () => {
    expect(kindOf(CAUSE_241)).toBe(kindOf(CAUSE_601))
  })

  test("counts, window and recency survive a snapshot", () => {
    reset()
    recordFailure({ cause: CAUSE_241, session: "ses_a", classification: "heartbeat-timeout" })
    recordFailure({ cause: CAUSE_601, session: "ses_b", classification: "heartbeat-timeout" })
    recordFailure({ cause: "worker-failure: Failed to execute statement", session: "ses_c" })
    recordRecovery("session.lease.stale.recovered")
    recordRecovery("session.lease.stale.recovered")

    const snap = snapshot()
    expect(snap.total).toBe(3)
    expect(snap.failures[0]!.count).toBe(2)
    expect(snap.failures[0]!.latest).toBe(CAUSE_601)
    expect(snap.failures[0]!.lastSession).toBe("ses_b")
    expect(snap.failures[0]!.lastClassification).toBe("heartbeat-timeout")
    expect(snap.failures[0]!.kind).toBe("heartbeat-timeout")
    expect(snap.failures[0]!.severity).toBe("stall")
    expect(snap.failures[0]!.monitoring).toBe("always")
    expect(snap.recoveries.filter((row) => !row.name.startsWith("supervisor."))).toEqual([
      { name: "session.lease.stale.recovered", count: 2 },
    ])
    expect(snap.recent[0]!.session).toBe("ses_c")
    expect(snap.now).toBeGreaterThanOrEqual(snap.startedAt)
  })

  test("the supervisor's own starts and health-kills show up when it handed them down", () => {
    reset()
    const previousStarts = process.env.NOVACLAW_SUPERVISOR_STARTS
    const previousKills = process.env.NOVACLAW_SUPERVISOR_HEALTH_KILLS
    process.env.NOVACLAW_SUPERVISOR_STARTS = "7"
    process.env.NOVACLAW_SUPERVISOR_HEALTH_KILLS = "3"
    try {
      expect(snapshot().recoveries.filter((row) => row.name.startsWith("supervisor."))).toEqual([
        { name: "supervisor.server-starts", count: 7 },
        { name: "supervisor.health-kills", count: 3 },
      ])
      delete process.env.NOVACLAW_SUPERVISOR_HEALTH_KILLS
      expect(snapshot().recoveries.filter((row) => row.name.startsWith("supervisor."))).toEqual([
        { name: "supervisor.server-starts", count: 7 },
      ])
    } finally {
      if (previousStarts === undefined) delete process.env.NOVACLAW_SUPERVISOR_STARTS
      else process.env.NOVACLAW_SUPERVISOR_STARTS = previousStarts
      if (previousKills === undefined) delete process.env.NOVACLAW_SUPERVISOR_HEALTH_KILLS
      else process.env.NOVACLAW_SUPERVISOR_HEALTH_KILLS = previousKills
    }
  })

  test("the recent ring is bounded, so a storm cannot grow it", () => {
    reset()
    for (let i = 0; i < 200; i++)
      recordFailure({ cause: "worker-failure: Failed to execute statement", session: `ses_${i}` })
    expect(snapshot().total).toBe(200)
    expect(snapshot().recent.length).toBe(50)
  })
})
