export * as WorkerWatch from "./worker-watch"

import { Effect, Layer, Schedule } from "effect"
import { makeGlobalNode } from "@novaclaw/core/effect/app-node"
import { Log } from "@novaclaw/schema/log"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { WorkerBudget, configuredWorkerLimitBytes } from "./worker-budget"
import { ProcessCommit } from "@novaclaw/core/util/process-commit"
import { WorkerRegistry } from "./worker-registry"
import { Pressure } from "./pressure"


export const TICK = "5 seconds"

export const fleetLimitBytes = WorkerBudget.fleetLimitBytes

export const CONSECUTIVE = 3

export const observe = Effect.gen(function* () {
  const pids = WorkerRegistry.pids()
  if (pids.length === 0) return "idle" as const
  const sample = yield* Effect.promise(() => ProcessCommit.sample(pids))
  if (sample.unavailable !== undefined) return "unmeasured" as const
  const total = sample.readings.reduce((sum, reading) => sum + reading.bytes, 0)
  yield* Log.event("resource.fleet.measure", {
    "resource.count": sample.readings.length,
    "resource.bytes": total,
    "resource.metric": sample.metric,
  })
  return { readings: sample.readings, total } as const
})

export const node = makeGlobalNode({
  name: "storage/worker-watch",
  layer: Layer.effectDiscard(
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      let streak = 0
      let announced = false
      const tick = Effect.gen(function* () {
        const seen = yield* observe
        if (seen === "idle" || seen === "unmeasured") {
          streak = 0
          announced = false
          return
        }
        const stored = yield* settings.all()
        const host = yield* Effect.promise(() => Pressure.memory())
        const limits: WorkerBudget.Limits = {
          perWorkerBytes: configuredWorkerLimitBytes(stored) ?? Number.POSITIVE_INFINITY,
          fleetBytes: fleetLimitBytes(host.known ? host.limitBytes : undefined),
          consecutiveSamples: CONSECUTIVE,
        }
        const decision = WorkerBudget.decide({ readings: seen.readings, streak, limits })
        if (decision.action === "none") {
          streak = 0
          announced = false
          return
        }
        streak += 1
        if (announced) return
        announced = true
        yield* Log.event("resource.fleet.exceeded", {
          "resource.breach": decision.breach,
          "resource.count": seen.readings.length,
          "resource.bytes": seen.total,
          "resource.limit": decision.limitBytes,
        })
      }).pipe(Effect.catchCause(() => Effect.void))
      yield* Effect.forkScoped(tick.pipe(Effect.repeat(Schedule.spaced(TICK))))
    }),
  ),
  deps: [SettingsConfigStore.node],
})
