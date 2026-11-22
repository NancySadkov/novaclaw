import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { SessionDriveState } from "./drive-state"

describe("SessionDriveState", () => {
  test("a snapshot written in one run is read back in the next", async () => {
    const state = SessionDriveState.make()
    const run = <A>(body: Effect.Effect<A>) => Effect.runPromise(state.withSession("ses_a", body))
    await run(state.save("ses_a", { ...SessionDriveState.empty, barren: { barren: 2, lastOpened: 199 } }))
    const seen = await run(state.load("ses_a"))
    expect(seen.barren).toEqual({ barren: 2, lastOpened: 199 })
  })

  test("recovery latches survive a worker drain", async () => {
    const state = SessionDriveState.make()
    const snapshot = {
      ...SessionDriveState.empty,
      request: { asked: true, limit: 3, named: ["read"] },
    }
    await Effect.runPromise(state.withSession("ses_recovery", state.save("ses_recovery", snapshot)))
    expect(await Effect.runPromise(state.withSession("ses_recovery", state.load("ses_recovery")))).toEqual(snapshot)
  })

  test("a session nobody has written answers `empty`, never undefined", async () => {
    const state = SessionDriveState.make()
    expect(await Effect.runPromise(state.load("ses_unknown"))).toEqual(SessionDriveState.empty)
  })

  test("🔴 an idle session is swept after the forgiveness window, and a live one is pinned", async () => {
    let now = 1_000
    const state = SessionDriveState.make({ now: () => now, forgivenessMs: 100 })
    const snapshot = { ...SessionDriveState.empty, opened: ["a"] }
    await Effect.runPromise(state.withSession("ses_idle", state.save("ses_idle", snapshot)))
    now += 50
    expect((await Effect.runPromise(state.withSession("ses_idle", state.load("ses_idle")))).opened).toEqual(["a"])
    now += 200
    await Effect.runPromise(state.withSession("ses_other", Effect.void))
    expect(await Effect.runPromise(state.load("ses_idle"))).toEqual(SessionDriveState.empty)
  })

  test("a session pinned by a live run is not swept, however long the run takes", async () => {
    let now = 1_000
    const state = SessionDriveState.make({ now: () => now, forgivenessMs: 100 })
    const snapshot = { ...SessionDriveState.empty, opened: ["icon_001.svg"] }
    const seen = await Effect.runPromise(
      state.withSession(
        "ses_live",
        Effect.gen(function* () {
          yield* state.save("ses_live", snapshot)
          now += 10_000
          yield* state.withSession("ses_other", Effect.void)
          return yield* state.load("ses_live")
        }),
      ),
    )
    expect(seen.opened).toEqual(["icon_001.svg"])
  })
})
