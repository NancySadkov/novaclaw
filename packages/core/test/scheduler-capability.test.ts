import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { ScheduleScheduler } from "@novaclaw/core/schedule/scheduler"

describe("scheduler capability", () => {
  test("a poisoned scheduler cannot kill boot, and boot does not even build it", async () => {
    let refuse = true
    let builds = 0
    const poisoned = Layer.effect(
      ScheduleScheduler.Service,
      Effect.sync(() => {
        builds++
        if (refuse) throw new Error("forced scheduler boot defect")
        return ScheduleScheduler.Service.of({} as never)
      }),
    )
    const graph = AppNodeBuilder.build(LayerNode.group([ScheduleScheduler.capabilityNode]), [
      [ScheduleScheduler.node, poisoned],
    ])

    await Effect.runPromise(
      Effect.gen(function* () {
        const capability = yield* ScheduleScheduler.capabilityNode.service

        expect(yield* capability.status).toEqual({ state: "idle" })
        expect(builds).toBe(0)

        const result = yield* capability.get
        expect(result.ok).toBe(false)
        expect(yield* capability.status).toMatchObject({
          state: "unavailable",
          reason: { capability: "schedule-scheduler", kind: "failed" },
          attempts: 1,
        })

        yield* capability.get
        expect(builds).toBe(1)

        refuse = false
        expect(yield* capability.retry).toMatchObject({ state: "ready" })
        expect(builds).toBe(2)
      }).pipe(Effect.provide(graph)),
    )
  })

  test("the same defect, wired without the capability edge, does kill the boot", async () => {
    const poisoned = Layer.effect(
      ScheduleScheduler.Service,
      Effect.sync((): never => {
        throw new Error("forced scheduler boot defect")
      }),
    )
    const graph = AppNodeBuilder.build(LayerNode.group([ScheduleScheduler.node]), [[ScheduleScheduler.node, poisoned]])

    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* ScheduleScheduler.Service
      }).pipe(Effect.provide(graph)),
    ).then(
      () => "survived",
      () => "died",
    )
    expect(outcome).toBe("died")
  })
})
