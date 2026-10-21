import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { JhArtifact } from "../src/jh/artifact"
import { JhBudget } from "../src/jh/budget"
import { JhBasicTools } from "../src/jh/tools-basic"
import { JhEngine } from "../src/jh/engine"
import { JhVerifier } from "../src/jh/verifier"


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

function probe(opts: {
  readonly steps: ReadonlyArray<string>
  readonly shell?: (command: string) => { exitCode: number; output: string }
  readonly actionOutput?: string
  readonly artifacts?: Record<string, string>
  readonly verifyGoal?: boolean
  readonly goalAchieved?: boolean
  readonly taskComplete?: JhEngine.Deps["taskComplete"]
  readonly maxTotalSteps?: number
  readonly maxDepth?: number
}) {
  const prompts: string[] = []
  const oracleSaw: string[] = []
  let i = 0
  const deps: JhEngine.Deps = {
    introspect: (p) => {
      prompts.push(p.user)
      if (p.user.includes("Is the goal fully achieved?"))
        return Effect.succeed(JSON.stringify({ achieved: opts.goalAchieved ?? false, missing: "not verified" }))
      return Effect.succeed(opts.steps[i++] ?? opts.steps[opts.steps.length - 1] ?? atom())
    },
    executor: {
      run: () =>
        Effect.succeed({
          ok: true,
          output: opts.actionOutput ?? "o",
          artifacts: new Map(Object.entries(opts.artifacts ?? {})),
        }),
    },
    runner: {
      run: ({ command }) => {
        const r = opts.shell?.(command) ?? { exitCode: 0, output: "" }
        return Effect.succeed({ exitCode: r.exitCode, output: r.output, timedOut: false })
      },
    },
    artifacts: JhArtifact.memory(),
    fileExists: () => false,
    cwd: ".",
    toolNames: JhBasicTools.TOOL_NAMES,
    ...(opts.verifyGoal === undefined ? {} : { verifyGoal: opts.verifyGoal }),
    ...(opts.taskComplete === undefined
      ? {}
      : {
          taskComplete: (input: { workspace: string; lastOutput: string }) => {
            oracleSaw.push(input.lastOutput)
            return opts.taskComplete!(input)
          },
        }),
    limits: { maxDepth: opts.maxDepth ?? 0, maxTotalSteps: opts.maxTotalSteps ?? 4 },
    trigger: JhBudget.DEFAULT_TRIGGER,
  }
  return { deps, prompts, oracleSaw }
}
const run = (p: ReturnType<typeof probe>) => Effect.runPromise(JhEngine.runTask(p.deps, { goal: "the task" }))
const details = (r: JhEngine.Report): string[] =>
  r.state.log.filter((e) => e.type === "verification").map((e) => String((e as { detail?: unknown }).detail))
const committed = (r: JhEngine.Report): boolean => r.state.log.some((e) => e.type === "committed")

describe("`artifact_present` over a step that declared no `produces` never reports the step verified", () => {
  test("🔴 the step is REFUSED as unverifiable — not passed, and not blamed for a failure we never saw", async () => {
    const p = probe({ steps: [atom()] })
    const r = await run(p)
    console.log(`[vacuous] status=${r.status} committed=${committed(r)} verdicts=${JSON.stringify(details(r))}`)
    expect(committed(r)).toBe(false)
    expect(r.status).not.toBe("done")
    expect(details(r).some((d) => d.includes("NOTHING to check"))).toBe(true)
    expect(details(r).some((d) => d.includes("declare in `produces`"))).toBe(true)
    expect(details(r).some((d) => d.includes("missing or empty"))).toBe(false)
  })

  test("the control: the SAME step WITH a declared produce that IS there still passes", async () => {
    const p = probe({
      steps: [atom({ produces: [{ id: "out", type: "note" }] })],
      artifacts: { out: "the artifact" },
    })
    const r = await run(p)
    console.log(`[vacuous] control-present status=${r.status} committed=${committed(r)}`)
    expect(committed(r)).toBe(true)
    expect(r.status).toBe("done")
  })

  test("the control: a declared produce that is MISSING still fails, and still says so plainly", async () => {
    const p = probe({ steps: [atom({ produces: [{ id: "out", type: "note" }] })], artifacts: {} })
    const r = await run(p)
    console.log(`[vacuous] control-missing status=${r.status} verdicts=${JSON.stringify(details(r))}`)
    expect(committed(r)).toBe(false)
    expect(details(r).some((d) => d.includes("declared produces missing or empty"))).toBe(true)
  })

  test("a real verifier can still certify it: the goal check reads the WORKSPACE, and its verdict decides", async () => {
    const yes = await run(probe({ steps: [atom()], verifyGoal: true, goalAchieved: true, maxTotalSteps: 6 }))
    const no = await run(probe({ steps: [atom()], verifyGoal: true, goalAchieved: false, maxTotalSteps: 6 }))
    console.log(`[vacuous] goal-check achieved → ${yes.status}; NOT achieved → ${no.status}`)
    expect(committed(yes)).toBe(true)
    expect(committed(no)).toBe(false)
  })
})

describe("`output_equals` fails a program that prints the right answer and then crashes", () => {
  const oe = atom({
    tool: "run",
    args: { command: "./p" },
    check: { type: "output_equals", command: "./p", expected: "42" },
  })

  test("🔴 the expected output with a NON-ZERO exit does not pass the strongest gate", async () => {
    const p = probe({ steps: [oe], shell: () => ({ exitCode: 3, output: "42" }) })
    const r = await run(p)
    console.log(`[output_equals] crash status=${r.status} verdicts=${JSON.stringify(details(r))}`)
    expect(committed(r)).toBe(false)
    expect(r.status).not.toBe("done")
    expect(details(r).some((d) => d.includes("exited 3"))).toBe(true)
    expect(details(r).some((d) => d.includes("expected 42, got 42"))).toBe(false)
  })

  test("the control: the SAME output with exit 0 still passes — the check is fixed, not broken", async () => {
    const p = probe({ steps: [oe], shell: () => ({ exitCode: 0, output: "42" }) })
    const r = await run(p)
    console.log(`[output_equals] control status=${r.status} committed=${committed(r)}`)
    expect(committed(r)).toBe(true)
    expect(r.status).toBe("done")
  })

  test("the neighbour it was measured against: `run` has always failed a non-zero exit", async () => {
    const crash = { exitCode: 3, output: "42" }
    const asRun = await Effect.runPromise(
      JhVerifier.verify({
        check: { type: "run", command: "./p" },
        cwd: ".",
        runner: { run: () => Effect.succeed({ ...crash, timedOut: false }) },
        fileExists: () => false,
        produced: "none_declared",
      }),
    )
    const asOutputEquals = await Effect.runPromise(
      JhVerifier.verify({
        check: { type: "output_equals", command: "./p", expected: "42" },
        cwd: ".",
        runner: { run: () => Effect.succeed({ ...crash, timedOut: false }) },
        fileExists: () => false,
        produced: "none_declared",
      }),
    )
    console.log(`[output_equals] run.ok=${asRun.ok} output_equals.ok=${asOutputEquals.ok}`)
    expect(asRun.ok).toBe(false)
    expect(asOutputEquals.ok).toBe(false)
  })
})

describe("after the verify gate runs the program, the judges read THAT output, not the earlier action's", () => {
  const ACTION = "ACTION-OUT-aaa"
  const GATE = "GATE-OUT-bbb"

  test("🔴 the recovery context the model reads next carries the GATE's output", async () => {
    const p = probe({
      steps: [atom({ tool: "run", args: { command: "./p" }, check: { type: "run", command: "./p", expect: "ZZZ" } })],
      actionOutput: ACTION,
      shell: () => ({ exitCode: 0, output: GATE }), // the gate re-runs it; `expect` misses → recovery
      maxTotalSteps: 3,
    })
    await run(p)
    const withOutputBlock = p.prompts.filter((s) => s.includes("# Most recent program output"))
    console.log(
      `[stale-stdout] ${withOutputBlock.length} prompt(s) carried an output block; ` +
        `GATE in ${withOutputBlock.filter((s) => s.includes(GATE)).length}, ` +
        `ACTION in ${withOutputBlock.filter((s) => s.includes(ACTION)).length}`,
    )
    expect(withOutputBlock.length).toBeGreaterThan(0)
    expect(withOutputBlock.some((s) => s.includes(GATE))).toBe(true)
    expect(withOutputBlock.every((s) => !s.includes(ACTION))).toBe(true)
  })

  test("🔴 the completion oracle judges the GATE's output — and the run's own status turns on it", async () => {
    const p = probe({
      steps: [
        atom({ goal: "whole task" }), // atomic root + an oracle → soft-decompose
        JSON.stringify({
          goal: "root",
          size: "needs_decomposition",
          success: "ok",
          substeps: [
            {
              goal: "run it",
              size: "atomic",
              tool: "run",
              args: { command: "./p" },
              success: "ok",
              check: { type: "run", command: "./p" },
              produces: [],
            },
          ],
        }),
        atom({ goal: "run it", tool: "run", args: { command: "./p" }, check: { type: "run", command: "./p" } }),
      ],
      actionOutput: ACTION,
      shell: () => ({ exitCode: 0, output: GATE }),
      taskComplete: ({ lastOutput }) => ({ done: lastOutput.includes(GATE), detail: `oracle saw: ${lastOutput}` }),
      maxDepth: 2,
      maxTotalSteps: 6,
    })
    const r = await run(p)
    console.log(`[stale-stdout] oracle was handed ${JSON.stringify(p.oracleSaw)}; status=${r.status}`)
    expect(p.oracleSaw.length).toBeGreaterThan(0)
    expect(p.oracleSaw.includes(ACTION)).toBe(true)
    expect(p.oracleSaw.includes(GATE)).toBe(true)
    expect(p.oracleSaw[p.oracleSaw.length - 1]).toBe(GATE)
    expect(r.status).toBe("done")
  })
})
