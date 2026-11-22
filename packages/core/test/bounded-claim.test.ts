import { expect, test } from "bun:test"
import { Effect } from "effect"
import { BoundedClaim } from "@novaclaw/core/session/runner/bounded-claim"

test("🔴 a nudge check that never finishes cannot hold the turn: it yields no nudges once the bound passes", async () => {
  const started = Date.now()
  const claimed = await Effect.runPromise(
    BoundedClaim.bounded(Effect.never as Effect.Effect<readonly string[]>, {
      sessionID: "ses_bounded",
      event: "tool-result",
      boundMs: 50,
    }),
  )
  expect(claimed).toEqual([])
  expect(Date.now() - started).toBeLessThan(2_000)
})

test("a nudge check that finishes in time is passed through unchanged", async () => {
  const claimed = await Effect.runPromise(
    BoundedClaim.bounded(Effect.succeed(["nudge"]), { sessionID: "ses_bounded", event: "tool-result", boundMs: 50 }),
  )
  expect(claimed).toEqual(["nudge"])
})
