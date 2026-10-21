import { describe, expect } from "bun:test"
import { Effect, Schema } from "effect"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { OwnedRuntimeContext } from "@novaclaw/core/session/owned-runtime-context"
import { SystemContext } from "@novaclaw/core/system-context"
import { it } from "./lib/effect"

const MINUTE = 60_000
const observation = (observedAt: number, command = "blender --background scene.blend --render-anim"): OwnedRuntimeContext.Observation => ({
  observedAt,
  heartbeatMinutes: 60,
  shells: [
    {
      id: "job_render",
      sessionID: "ses_officer",
      command,
      startedAt: 10 * MINUTE,
    },
  ],
})

describe("OwnedRuntimeContext", () => {
  it.effect("renders shell ownership and exact stop controls", () =>
    Effect.gen(function* () {
      const generated = yield* SystemContext.initialize(OwnedRuntimeContext.make(observation(65 * MINUTE)))

      expect(generated.baseline).toContain("job_render · owner ses_officer")
      expect(generated.baseline).toContain('`{"job":"<job id>","action":"stop"}`')
      expect(generated.baseline).toContain("compaction and restarts do not erase it")
    }),
  )

  it.effect("keeps an unchanged ledger quiet until its rolling heartbeat is due", () =>
    Effect.gen(function* () {
      const initial = yield* SystemContext.initialize(OwnedRuntimeContext.make(observation(65 * MINUTE)))

      expect(
        yield* SystemContext.reconcile(OwnedRuntimeContext.make(observation(124 * MINUTE)), initial.snapshot),
      ).toEqual({ _tag: "Unchanged" })

      const due = yield* SystemContext.reconcile(OwnedRuntimeContext.make(observation(125 * MINUTE)), initial.snapshot)
      expect(due._tag).toBe("Updated")
      if (due._tag === "Updated") expect(due.text).toContain("persistent heartbeat")
    }),
  )

  it.effect("reports shell changes immediately and removal when the last owned entity stops", () =>
    Effect.gen(function* () {
      const initial = yield* SystemContext.initialize(OwnedRuntimeContext.make(observation(65 * MINUTE)))
      const changed = yield* SystemContext.reconcile(
        OwnedRuntimeContext.make(observation(66 * MINUTE, "blender --background other.blend --render-anim")),
        initial.snapshot,
      )
      expect(changed._tag).toBe("Updated")

      const removed = yield* SystemContext.reconcile(SystemContext.empty, initial.snapshot)
      expect(removed).toMatchObject({
        _tag: "Updated",
        text: expect.stringContaining("have stopped"),
        snapshot: {},
      })
    }),
  )

  it.effect("accepts a human minute cadence and refuses zero", () =>
    Effect.sync(() => {
      expect(Schema.decodeUnknownSync(ConfigAgent.Info)({ runtimeHeartbeatMinutes: 5 }).runtimeHeartbeatMinutes).toBe(5)
      expect(() => Schema.decodeUnknownSync(ConfigAgent.Info)({ runtimeHeartbeatMinutes: 0 })).toThrow()
    }),
  )

  it.effect("lets live ownership tighten an officer sleep to the configured heartbeat", () =>
    Effect.sync(() => {
      const current = observation(65 * MINUTE)
      expect(
        OwnedRuntimeContext.sleepMilliseconds({
          ordinaryMilliseconds: 10 * MINUTE,
          heartbeatMinutes: 2,
          observation: current,
        }),
      ).toBe(2 * MINUTE)
      expect(
        OwnedRuntimeContext.sleepMilliseconds({
          ordinaryMilliseconds: 10 * MINUTE,
          heartbeatMinutes: 2,
          observation: { ...current, shells: [] },
        }),
      ).toBe(10 * MINUTE)
    }),
  )
})
