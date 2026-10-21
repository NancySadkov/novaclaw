export * as Shutdown from "./shutdown"

import { Cause, Duration, Effect, Exit } from "effect"


export type Outcome = "settled" | "timed-out" | "failed"

export interface Task {
  readonly name: string
  readonly settle: Effect.Effect<unknown, unknown>
}

export interface Result {
  readonly name: string
  readonly outcome: Outcome
  readonly ms: number
  readonly detail?: string
}

export interface Report {
  readonly results: readonly Result[]
  readonly forced: readonly string[]
  readonly settledAll: boolean
  readonly ms: number
}

export const settleAll = (
  tasks: readonly Task[],
  deadline: Duration.Input,
  now: () => number = Date.now,
): Effect.Effect<Report> =>
  Effect.gen(function* () {
    const started = now()
    if (tasks.length === 0) return { results: [], forced: [], settledAll: true, ms: 0 }

    const results = yield* Effect.forEach(
      tasks,
      (task) =>
        Effect.gen(function* () {
          const taskStarted = now()
          const exit = yield* task.settle.pipe(
            Effect.timeoutOrElse({
              duration: deadline,
              orElse: () => Effect.succeed(TIMED_OUT),
            }),
            Effect.exit,
          )
          const ms = now() - taskStarted
          if (Exit.isFailure(exit))
            return { name: task.name, outcome: "failed" as const, ms, detail: Cause.pretty(exit.cause).slice(0, 500) }
          return exit.value === TIMED_OUT
            ? { name: task.name, outcome: "timed-out" as const, ms }
            : { name: task.name, outcome: "settled" as const, ms }
        }),
      { concurrency: "unbounded" },
    )

    const forced = results.filter((result) => result.outcome !== "settled").map((result) => result.name)
    return { results, forced, settledAll: forced.length === 0, ms: now() - started }
  })

const TIMED_OUT = Symbol.for("@novaclaw/Shutdown/timed-out")

export const describe = (report: Report): string =>
  report.settledAll
    ? `Everything settled in ${report.ms} ms.`
    : `Forced after ${report.ms} ms: ${report.forced.join(", ")}.` +
      ` Settled: ${report.results.filter((r) => r.outcome === "settled").length}/${report.results.length}.`
