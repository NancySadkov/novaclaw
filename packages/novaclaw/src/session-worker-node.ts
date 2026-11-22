import { Effect, Layer, ManagedRuntime, Tracer } from "effect"
import { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { SessionRunner } from "@novaclaw/core/session/runner"
import { SessionWorkerEntrypoint } from "./session-worker/entrypoint"
import { SessionWorkerRunnerLayer } from "./session-worker/runner-layer"
import { BashJobs } from "@novaclaw/core/tool/bash-jobs"
import { OpenSpans } from "@novaclaw/core/util/open-spans"
import { TimerGuard } from "./session-worker/timer-guard"

export const workerDone = SessionWorkerEntrypoint.run({
  drain: async (context) => {
    const runtime = ManagedRuntime.make(
      SessionWorkerRunnerLayer.make(context.capabilities, context.location).pipe(
        Layer.provideMerge(Layer.succeed(Tracer.Tracer, OpenSpans.tracer)),
      ),
    )
    const unregisterCommandStop = context.registerCommandStop((commandID, reason) =>
      runtime.runPromise(
        BashJobs.Service.use((jobs) => jobs.stop(commandID, context.lease.sessionID, reason)).pipe(
          Effect.catchTag("BashJobs.NotFoundError", () => Effect.void),
          Effect.asVoid,
        ),
      ),
    )
    const effectBeat = runtime.runFork(
      Effect.forever(Effect.sleep("2 seconds").pipe(Effect.andThen(Effect.sync(TimerGuard.effectBeat)))),
    )
    try {
      await runtime.runPromise(
        SessionRunner.Service.use((runner) =>
          runner.run({ sessionID: context.lease.sessionID, force: context.force }),
        ).pipe(
          Effect.provideService(SessionExecutionAttempt.Current, context.capabilities.execution),
          Effect.withTracer(OpenSpans.tracer),
        ),
        { signal: context.signal },
      )
    } finally {
      effectBeat.interruptUnsafe()
      unregisterCommandStop()
      await runtime.dispose()
    }
  },
})

workerDone.catch((error: unknown) => {
  process.stderr.write(`session worker failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`)
  process.exitCode = 1
})
