export * as JhProbe from "./probe"


import { Effect } from "effect"
import { Hash } from "../util/hash"
import { JhBudget } from "./budget"
import type { JhArtifact } from "./artifact"

export interface BatteryTask {
  readonly k: number
  readonly artifacts: ReadonlyArray<JhArtifact.Stored>
  readonly stepGoal: string
  readonly expected: string
}

export function batteryTask(k: number, seed: number): BatteryTask {
  let state = seed >>> 0
  const lcg = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state
  }
  const artifacts: JhArtifact.Stored[] = []
  let sum = 0
  for (let i = 1; i <= k; i++) {
    const n = 1000 + (lcg() % 9000)
    sum += n
    const content = String(n)
    artifacts.push({ id: `art-${i}`, type: "note", hash: Hash.sha256(content), content })
  }
  const values = artifacts.map((a) => a.content).join(", ")
  const stepGoal = `Compute the sum of these ${k} integers and output ONLY the resulting integer (no words, no commas, no explanation): ${values}.`
  return { k, artifacts, stepGoal, expected: String(sum) }
}

export interface StaircaseResult {
  readonly trace: ReadonlyArray<{ readonly k: number; readonly passed: boolean }>
  readonly estimate: number | undefined
}

export function staircaseDriver(input: {
  readonly run: (task: BatteryTask) => Effect.Effect<boolean>
  readonly seed: number
  readonly start: number
  readonly stepSize: number
  readonly maxProbes: number
}): Effect.Effect<StaircaseResult> {
  return Effect.gen(function* () {
    let staircase = JhBudget.staircaseInit(input.start, input.stepSize)
    const trace: { k: number; passed: boolean }[] = []
    for (let probe = 0; probe < input.maxProbes; probe++) {
      const k = Math.max(1, Math.round(staircase.level))
      const passed = yield* input.run(batteryTask(k, input.seed + probe))
      trace.push({ k, passed })
      staircase = JhBudget.staircaseUpdate(staircase, passed)
      if (staircase.reversals.length >= 1 && staircase.stepSize > 1) {
        staircase = { ...staircase, stepSize: 1 }
      }
      if (staircase.reversals.length >= 6) break
    }
    return { trace, estimate: JhBudget.staircaseEstimate(staircase) }
  })
}
