import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { JhArtifact } from "./artifact"
import { JhBudget } from "./budget"
import { JhBasicTools } from "./tools-basic"
import { JhEngine } from "./engine"


const atom = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    goal: "leaf",
    size: "atomic",
    tool: "note",
    args: { text: "x" },
    success: "ok",
    check: { type: "artifact_present" },
    produces: [],
    ...over,
  })

interface GateOpts {
  readonly gate?: ReadonlyArray<boolean>
  readonly checks?: number
  readonly taskComplete?: JhEngine.Deps["taskComplete"]
  readonly noGate?: boolean
  readonly goalCheck?: string
}

function harness(opts: GateOpts) {
  const steps = [
    atom({ goal: "whole task" }), // root replies atomic → forced soft-decompose
    JSON.stringify({
      goal: "root",
      size: "needs_decomposition",
      success: "ok",
      substeps: [
        {
          goal: "run it",
          size: "atomic",
          tool: "run",
          args: { command: "x" },
          success: "ok",
          check: { type: "run", command: "x" },
          produces: [],
        },
      ],
    }),
    atom({ goal: "run it", tool: "run", args: { command: "x" }, check: { type: "run", command: "x" }, produces: [] }),
  ]
  let i = 0
  let gateCalls = 0
  const prompts: string[] = []
  const verdicts = opts.gate ?? [false]
  const deps: JhEngine.Deps = {
    introspect: (p) => {
      prompts.push(p.user)
      return p.user.includes("Is the goal fully achieved?")
        ? Effect.succeed(opts.goalCheck ?? `{"achieved": true, "missing": "", "evidence": "PROOF"}`)
        : Effect.succeed(steps[i++] ?? atom())
    },
    executor: { run: () => Effect.succeed({ ok: true, output: "ran", artifacts: new Map<string, string>() }) },
    runner: { run: () => Effect.succeed({ exitCode: 0, output: "", timedOut: false }) },
    artifacts: JhArtifact.memory(),
    fileExists: () => false,
    cwd: ".",
    toolNames: JhBasicTools.TOOL_NAMES,
    listFiles: () => [{ name: "out.txt", content: "RESULT PROOF done" }],
    forceRootDecompose: true,
    verifyGoal: true,
    ...(opts.taskComplete === undefined ? {} : { taskComplete: opts.taskComplete }),
    ...(opts.noGate === true
      ? {}
      : {
          completionGate: () =>
            Effect.sync(() => {
              const ok = verdicts[Math.min(gateCalls, verdicts.length - 1)]!
              gateCalls++
              return { ok, detail: ok ? "checks pass" : "the test command failed with exit 1" }
            }),
        }),
    ...(opts.checks === undefined ? {} : { completionGateChecks: opts.checks }),
    limits: { maxDepth: 2, maxTotalSteps: 16 },
    trigger: JhBudget.DEFAULT_TRIGGER,
  }
  return { deps, gateCalls: () => gateCalls, prompts: () => prompts }
}

const run = (h: ReturnType<typeof harness>, resume?: JhEngine.State) =>
  Effect.runPromise(JhEngine.runTask(h.deps, { goal: "the task" }, resume))

const gateEntries = (r: JhEngine.Report) => r.state.log.filter((e) => e.type === "completion_gate")

function assertNoUnverifiedDone(r: JhEngine.Report, gated: boolean): void {
  if (r.status !== "done" || !gated) return
  const green = r.state.log.findIndex((e) => e.type === "completion_gate" && (e as { ok: boolean }).ok)
  const done = r.state.log.findIndex((e) => e.type === "task_done")
  expect(green).toBeGreaterThanOrEqual(0)
  expect(green).toBeLessThan(done)
}

describe("completion gate — the mechanical veto over a self-attested done", () => {
  test("a RED gate refuses the whole-task done even though the goal-check said achieved", async () => {
    const h = harness({ gate: [false] })
    const r = await run(h)
    expect(r.status).toBe("blocked")
    expect(r.reason).toBe("completion_unverified")
    expect(
      r.state.log.some(
        (e) => e.type === "verification" && String((e as { detail?: unknown }).detail).includes("task goal achieved"),
      ),
    ).toBe(true)
    expect(r.state.log.some((e) => e.type === "task_done")).toBe(false)
    assertNoUnverifiedDone(r, true)
  })

  test("NEGATIVE CONTROL — the identical run with a GREEN gate reports done", async () => {
    const h = harness({ gate: [true] })
    const r = await run(h)
    expect(r.status).toBe("done")
    expect(h.gateCalls()).toBe(1)
    assertNoUnverifiedDone(r, true)
  })

  test("NEGATIVE CONTROL — with NO gate the engine is unchanged: the goal-check alone commits", async () => {
    const h = harness({ noGate: true })
    const r = await run(h)
    expect(r.status).toBe("done")
    expect(gateEntries(r)).toEqual([])
  })

  test("a refusal GROWS a fix node naming the failure, then re-checks (repair, not a dead end)", async () => {
    const h = harness({ gate: [false, true] })
    const r = await run(h)
    expect(r.status).toBe("done")
    expect(h.gateCalls()).toBe(2)
    const root = r.state.tree.nodes.get(r.state.tree.root)!
    expect(root.children.length).toBeGreaterThan(1)
    expect(h.prompts().some((p) => p.includes("the test command failed with exit 1"))).toBe(true)
    assertNoUnverifiedDone(r, true)
  })
})

describe("completion gate — the MECHANICAL hard stop", () => {
  test("an always-red gate runs exactly completionGateChecks times, then reports NOT VERIFIED", async () => {
    const h = harness({ gate: [false], checks: 2 })
    const r = await run(h)
    expect(h.gateCalls()).toBe(2)
    expect(r.status).toBe("blocked")
    expect(r.reason).toBe("completion_unverified")
    const spent = gateEntries(r).filter((e) => (e as { spent: boolean }).spent)
    expect(spent.length).toBe(0)
  })

  test("NEGATIVE CONTROL — the bound MOVES: a cap of 1 stops after one check", async () => {
    const h = harness({ gate: [false], checks: 1 })
    const r = await run(h)
    expect(h.gateCalls()).toBe(1)
    expect(r.reason).toBe("completion_unverified")
  })

  test("a spent budget REFUSES rather than passing — it is a cost cap, not an amnesty", async () => {
    const h = harness({ gate: [true], checks: 0 })
    const r = await run(h)
    expect(h.gateCalls()).toBe(0)
    expect(r.status).toBe("blocked")
    expect(r.reason).toBe("completion_unverified")
    expect(gateEntries(r).every((e) => (e as { spent: boolean }).spent && !(e as { ok: boolean }).ok)).toBe(true)
    expect(r.state.log.some((e) => e.type === "task_done")).toBe(false)
    assertNoUnverifiedDone(r, true)
  })

  test("resume cannot replenish a spent completion-verifier budget", async () => {
    const first = harness({ gate: [true], checks: 1 })
    const done = await run(first)
    expect(done.status).toBe("done")
    expect(done.state.controller.gateChecks).toBe(1)
    const next = harness({ gate: [true], checks: 1 })
    const resumed = await run(next, done.state)
    expect(next.gateCalls()).toBe(0)
    expect(resumed.status).toBe("blocked")
    expect(resumed.reason).toBe("completion_unverified")
  })

  test("a repeatedly-re-asked spent gate logs its refusal ONCE (the log is not unbounded)", async () => {
    const h = harness({ gate: [false], checks: 0, taskComplete: () => ({ done: true, detail: "d", score: 1 }) })
    const r = await run(h)
    expect(r.status).toBe("blocked")
    expect(gateEntries(r).length).toBe(1)
    assertNoUnverifiedDone(r, true)
  })
})

describe("completion gate — every done path asks", () => {
  test("the ORACLE-DONE short-circuit cannot skip it", async () => {
    const h = harness({ gate: [false], taskComplete: () => ({ done: true, detail: "d", score: 1 }) })
    const r = await run(h)
    expect(r.state.log.some((e) => e.type === "oracle_done")).toBe(false)
    expect(r.status).not.toBe("done")
    assertNoUnverifiedDone(r, true)
  })

  test("NEGATIVE CONTROL — the same oracle with a GREEN gate does short-circuit to done", async () => {
    const h = harness({ gate: [true], taskComplete: () => ({ done: true, detail: "d", score: 1 }) })
    const r = await run(h)
    expect(r.state.log.some((e) => e.type === "oracle_done")).toBe(true)
    expect(r.status).toBe("done")
    assertNoUnverifiedDone(r, true)
  })

  test("a RESUMED tree whose root is already committed is re-verified, not trusted", async () => {
    const seed = await run(harness({ gate: [true] }))
    expect(seed.status).toBe("done")
    const resumedRed = await run(harness({ gate: [false] }), seed.state)
    expect(resumedRed.status).toBe("blocked")
    expect(resumedRed.reason).toBe("completion_unverified")
    const resumedGreen = harness({ gate: [true] })
    const ok = await run(resumedGreen, seed.state)
    expect(ok.status).toBe("done")
    expect(resumedGreen.gateCalls()).toBe(1)
    assertNoUnverifiedDone(ok, true)
  })
})
