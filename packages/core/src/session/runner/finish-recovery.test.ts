import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

import { FinishReason } from "@novaclaw/llm"
import { FinishRecovery } from "./finish-recovery"
import { applySteerProvenance, isSteerText, STEER_PROVENANCE_PREFIX } from "../steer-provenance"


const NON_LENGTH = FinishReason.literals.filter((reason) => reason !== "length")

describe("the provider vocabulary this unit keys on", () => {
  test('`@novaclaw/llm` really does report truncation as "length"', () => {
    expect(FinishReason.literals).toContain("length")
    expect(NON_LENGTH.length).toBeGreaterThan(0)
  })
})

describe("FinishRecovery.decide — the two-strikes bound", () => {
  test("first truncation steers back to the cutoff, the second stops the run", () => {
    const state = FinishRecovery.initialState()
    const first = FinishRecovery.decide("length", false, state)
    expect(first.kind).toBe("continue")
    const second = FinishRecovery.decide("length", false, state)
    expect(second.kind).toBe("stop")
  })

  test("THE UPSTREAM BUG: decide writes the counter it reads, so it can never steer forever", () => {
    const state = FinishRecovery.initialState()
    expect(state.recoveries).toBe(0)
    const kinds = Array.from({ length: 10 }, () => FinishRecovery.decide("length", false, state).kind)
    expect(kinds.filter((kind) => kind === "continue").length).toBe(FinishRecovery.MAX_RECOVERIES)
    expect(kinds.slice(FinishRecovery.MAX_RECOVERIES).every((kind) => kind === "stop")).toBe(true)
    expect(state.recoveries).toBe(FinishRecovery.MAX_RECOVERIES)
  })

  test("the ledger is per-state: a fresh drain re-arms the one recovery", () => {
    const drainOne = FinishRecovery.initialState()
    FinishRecovery.decide("length", false, drainOne)
    expect(FinishRecovery.decide("length", false, drainOne).kind).toBe("stop")
    expect(FinishRecovery.decide("length", false, FinishRecovery.initialState()).kind).toBe("continue")
  })

  test("the counter does not reset on a good turn — an alternating run still terminates", () => {
    const state = FinishRecovery.initialState()
    expect(FinishRecovery.decide("length", false, state).kind).toBe("continue")
    expect(FinishRecovery.decide("stop", false, state).kind).toBe("none")
    expect(FinishRecovery.decide("tool-calls", true, state).kind).toBe("none")
    expect(FinishRecovery.decide("length", false, state).kind).toBe("stop")
  })
})

describe("negative controls — what must stay untouched", () => {
  test("no non-length finish is ever recovered, and none of them burns the budget", () => {
    for (const reason of NON_LENGTH) {
      const state = FinishRecovery.initialState()
      expect(FinishRecovery.decide(reason, false, state).kind).toBe("none")
      expect(FinishRecovery.decide(reason, true, state).kind).toBe("none")
      expect(state.recoveries).toBe(0)
      expect(FinishRecovery.decide("length", false, state).kind).toBe("continue")
    }
  })

  test("a turn that never settled (undefined finish) is not a truncation", () => {
    const state = FinishRecovery.initialState()
    expect(FinishRecovery.decide(undefined, false, state).kind).toBe("none")
    expect(state.recoveries).toBe(0)
  })

  test("a truncation the drain already continues past is left alone (the tool-call case)", () => {
    const state = FinishRecovery.initialState()
    expect(FinishRecovery.decide("length", true, state).kind).toBe("none")
    expect(state.recoveries).toBe(0)
    expect(FinishRecovery.decide("length", false, state).kind).toBe("continue")
  })

  test("an unrelated string is not silently treated as a truncation", () => {
    const state = FinishRecovery.initialState()
    expect(FinishRecovery.decide("Length", false, state).kind).toBe("none")
    expect(FinishRecovery.decide("max_tokens", false, state).kind).toBe("none")
    expect(state.recoveries).toBe(0)
  })
})

describe("what the model and the user are actually told", () => {
  const continued = FinishRecovery.decide("length", false, FinishRecovery.initialState())
  const stopped = (() => {
    const state = FinishRecovery.initialState()
    FinishRecovery.decide("length", false, state)
    return FinishRecovery.decide("length", false, state)
  })()

  test("the continuation names the cutoff, forbids redoing work, and demands one small step", () => {
    if (continued.kind !== "continue") throw new Error("expected continue")
    expect(continued.message).toContain("output-token limit")
    expect(continued.message.toLowerCase()).toContain("do not repeat")
    expect(continued.message.toLowerCase()).toContain("re-read")
  })

  test("the continuation is harness text — it goes out through the steer primitive, prefixed", () => {
    if (continued.kind !== "continue") throw new Error("expected continue")
    expect(continued.message.startsWith(STEER_PROVENANCE_PREFIX)).toBe(false)
    expect(isSteerText(continued.message)).toBe(false)
    expect(isSteerText(applySteerProvenance(continued.message))).toBe(true)
  })

  test("the stop notice names the real fix and the way out, not a truncation loop", () => {
    if (stopped.kind !== "stop") throw new Error("expected stop")
    expect(stopped.notice).toContain("⏸️")
    expect(stopped.notice.toLowerCase()).toContain("budget")
    expect(stopped.notice.toLowerCase()).toContain("smaller")
    expect(stopped.notice.toLowerCase()).toContain("send any message")
  })
})


const RUNNER_LLM = path.join(import.meta.dir, "llm.ts")
const runnerSource = fs.readFileSync(RUNNER_LLM, "utf8")
const steeringSource = fs.readFileSync(
  path.resolve(import.meta.dir, "..", "steering.ts"),
  "utf8",
)

describe("runner/llm.ts wiring", () => {
  test("guards the guard: the file was found and is the runner", () => {
    expect(runnerSource.length).toBeGreaterThan(10_000)
    expect(runnerSource).toContain("SessionRunner.manualCompaction")
  })

  test("the settled provider finish reason travels out of the turn", () => {
    expect(runnerSource).toContain("finish: stepSettlement?.finish")
    expect(runnerSource).toContain("readonly finish: string | undefined")
  })

  test("the drain asks THIS module, with the turn's own finish reason", () => {
    expect(runnerSource).toContain('import { FinishRecovery } from "./finish-recovery"')
    expect(runnerSource).toContain("FinishRecovery.initialState()")
    expect(runnerSource).toContain("FinishRecovery.decide(result.finish, result.needsContinuation, finishRecovery)")
  })

  test("the continuation reaches the model ONLY as the cut-reply nudge, through the provenance-stamping steer primitive", () => {
    const flat = runnerSource.replace(/\s+/g, " ")
    expect(flat).toContain('deliverNudges(input.sessionID, handoff.agent, { type: "cut-reply",')
    expect(flat).toContain("values: { CUT_REPLY: truncation.message },")
    expect(runnerSource.split("truncation.message").length - 1).toBe(1)
    expect(runnerSource).toContain("yield* Senses.feel(db, sessionID, { source: `${Senses.NUDGE_PREFIX}${nudge.id}`, text: Nudge.prompt(nudge, event) })")
    expect(steeringSource).toContain("applySteerProvenance(injection.text)")
  })

  test("the stop arm surfaces a notice and ends the RUN, not just the step loop", () => {
    expect(runnerSource).toContain("text: truncation.notice")
    expect(runnerSource).toContain("truncationHalted = true")
    expect(
      /if \(exitedMidDrain \|\| truncationHalted(?: \|\| \w+)*\) break/.test(runnerSource),
      "the drain-level break no longer leaves the run loop on `truncationHalted` — the stop arm would " +
        "end only the inner step loop, which is the defect this file exists to pin",
    ).toBe(true)
  })
})

describe('"length" is known in exactly one place under session/', () => {
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return walk(full)
      if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) return []
      return [full]
    })

  test("no OTHER session module hand-rolls a finish-reason truncation check", () => {
    const sessionSrc = path.join(import.meta.dir, "..")
    const files = walk(sessionSrc)
    expect(files.length).toBeGreaterThan(15)
    const offenders = files
      .map((file) => ({ id: path.relative(sessionSrc, file).split(path.sep).join("/"), file }))
      .filter((entry) => entry.id !== "runner/finish-recovery.ts")
      .filter((entry) => /(?:===|!==)\s*"length"/.test(fs.readFileSync(entry.file, "utf8")))
      .map((entry) => entry.id)
    expect(offenders).toEqual([])
  })
})
