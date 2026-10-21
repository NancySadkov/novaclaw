import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import {
  FAST_CRASH_GIVEUP,
  FAST_CRASH_MS,
  HISTORY_RESET_ALIVE_MS,
  SLOW_CRASH_GIVEUP,
  initialSuperviseState,
  superviseDecision,
  type SuperviseState,
} from "./supervise"

const MEASURED_LIFE_MS = 6 * 60_000

const run = (faults: ReadonlyArray<{ code: number; aliveMs: number }>) => {
  const actions: string[] = []
  let state: SuperviseState = initialSuperviseState
  for (const fault of faults) {
    const decision = superviseDecision(state, fault)
    actions.push(decision.action === "restart" ? `restart:${decision.delayMs}` : decision.action)
    if (decision.action !== "restart") return { actions, state, decision }
    state = decision.next
  }
  return { actions, state, decision: undefined }
}

describe("the restart ladder is reachable for the crash loop that actually happened", () => {
  test("🔴 a child that lives ~6 minutes and dies gives up, where the old policy never did", () => {
    const faults = Array.from({ length: 20 }, () => ({ code: 1, aliveMs: MEASURED_LIFE_MS }))
    const { actions, decision } = run(faults)
    expect(decision?.action).toBe("giveup")
    expect(actions.length).toBe(SLOW_CRASH_GIVEUP)
    expect(actions.slice(0, -1).every((action) => action.startsWith("restart:"))).toBe(true)
  })

  test("the old policy's own numbers make the giveup unreachable — the defect, replayed", () => {
    let fastCrashes = 0
    for (let i = 0; i < 50; i++) {
      fastCrashes = MEASURED_LIFE_MS < FAST_CRASH_MS ? fastCrashes + 1 : 0
    }
    expect(fastCrashes).toBe(0)
    expect(fastCrashes).toBeLessThan(FAST_CRASH_GIVEUP)
    // Pre-fix, that is a permanent restart loop. Post-fix the same sequence gives up on attempt
    // SLOW_CRASH_GIVEUP, asserted above. Both halves are in this file so the claim cannot rot.
  })

  test("a boot-crash loop still gives up on the FAST ladder, with its own diagnosis", () => {
    const faults = Array.from({ length: FAST_CRASH_GIVEUP + 5 }, () => ({ code: 1, aliveMs: 100 }))
    const { actions, decision } = run(faults)
    expect(decision?.action).toBe("giveup")
    expect(actions.length).toBe(FAST_CRASH_GIVEUP)
  })

  test("a server that does real work is forgiven, so an hour-long instance is not a crash loop", () => {
    const faults = Array.from({ length: 6 }, () => ({ code: 1, aliveMs: HISTORY_RESET_ALIVE_MS + 60_000 }))
    const { actions, decision } = run(faults)
    expect(decision).toBeUndefined()
    expect(actions).toHaveLength(6)
  })

  test("a genuine long run followed by one crash restarts at the BASE delay, not the cap", () => {
    const climbed: SuperviseState = { fastCrashes: 0, slowCrashes: 2, backoffMs: 30_000 }
    const decision = superviseDecision(climbed, { code: 1, aliveMs: HISTORY_RESET_ALIVE_MS + 1_000 })
    if (decision.action !== "restart") throw new Error("expected restart")
    expect(decision.delayMs).toBe(1_000)
    expect(decision.next.slowCrashes).toBe(0)
  })

  test("an exit 0 is never restarted, however deep the fault history", () => {
    for (const slowCrashes of [0, 1, 2]) {
      expect(
        superviseDecision({ fastCrashes: 0, slowCrashes, backoffMs: 30_000 }, { code: 0, aliveMs: 50 }),
      ).toEqual({ action: "stop-clean" })
    }
  })

  test("the windows are ordered so no two thresholds can disagree about what 'healthy' means", () => {
    expect(HISTORY_RESET_ALIVE_MS).toBeGreaterThan(60_000)
    expect(HISTORY_RESET_ALIVE_MS).toBeGreaterThan(MEASURED_LIFE_MS)
    expect(SLOW_CRASH_GIVEUP).toBeGreaterThan(0)
    expect(SLOW_CRASH_GIVEUP).toBeLessThan(FAST_CRASH_GIVEUP)
  })
})

describe("both supervisors say which ladder gave up", () => {
  for (const [label, file] of [
    ["serve.ts", "./cmd/serve.ts"],
    ["desktop server.ts", "../../../desktop/src/main/server.ts"],
  ] as const) {
    test(`${label} names both ladders`, () => {
      const source = readFileSync(new URL(file, import.meta.url), "utf8")
      const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "")
      const start = /(?:note|warn|console\.error)\(\s*`[^`]{0,80}crash loop/.exec(code)
      expect(start, `the giveup message must be emitted in ${label} — a rename must fail here`).not.toBeNull()
      const emitted = code.slice(start!.index, start!.index + 900)
      expect(emitted).toContain("FAST_CRASH_GIVEUP")
      expect(emitted).toContain("SLOW_CRASH_GIVEUP")
    })
  }
})
