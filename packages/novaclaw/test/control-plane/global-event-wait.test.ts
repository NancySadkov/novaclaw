import { expect, test } from "bun:test"
import { Effect, Exit } from "effect"
import { GlobalBus, MAX_LISTENERS } from "../../src/bus/global"
import { Workspace } from "../../src/control-plane/workspace"
import { WorkspaceV2 } from "@novaclaw/core/workspace"


const workspaceID = WorkspaceV2.ID.make("wrk_global_event_wait")

const stubDb = (rows: () => Array<{ id: string; seq: number }>) =>
  ({
    select: () => ({ from: () => ({ where: () => ({ all: () => Effect.sync(rows) }) }) }),
  }) as never

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

test("a steady stream of matching events does not restart the deadline", async () => {
  const stream = setInterval(() => {
    GlobalBus.emit("event", { workspace: workspaceID, payload: { type: "sync" } })
  }, 20)

  const startedAt = Date.now()
  try {
    const settled = await Promise.race([
      Effect.runPromise(
        Effect.exit(
          Workspace.waitUntilSynced({
            db: stubDb(() => []),
            workspaceID,
            state: { agg_never_synced: 5 },
            timeout: 300,
          }),
        ),
      ),
      delay(3_000).then(() => "still-waiting" as const),
    ])

    expect(settled).not.toBe("still-waiting")
    expect(Exit.isFailure(settled as never)).toBe(true)
    expect(Date.now() - startedAt).toBeLessThan(1_500)
  } finally {
    clearInterval(stream)
  }
}, 20_000)

test("an event that lands while the condition is being re-checked is not lost", async () => {
  let checks = 0
  const rows = () => {
    checks++
    if (checks > 1) return [{ id: "agg_late_wakeup", seq: 1 }]
    GlobalBus.emit("event", { workspace: workspaceID, payload: { type: "sync" } })
    return []
  }

  const startedAt = Date.now()
  const settled = await Promise.race([
    Effect.runPromise(
      Effect.exit(
        Workspace.waitUntilSynced({
          db: stubDb(rows),
          workspaceID,
          state: { agg_late_wakeup: 1 },
          timeout: 2_000,
        }),
      ),
    ),
    delay(5_000).then(() => "still-waiting" as const),
  ])

  expect(settled).not.toBe("still-waiting")
  expect(Exit.isSuccess(settled as never)).toBe(true)
  expect(checks).toBeGreaterThanOrEqual(2)
  expect(Date.now() - startedAt).toBeLessThan(1_000)
}, 20_000)

test("the global bus is capped for its real subscriber count, not Node's default ten", () => {
  expect(MAX_LISTENERS).toBeGreaterThan(10)
  expect(GlobalBus.getMaxListeners()).toBe(MAX_LISTENERS)

  const warnings: string[] = []
  const emitWarning = process.emitWarning
  const listeners = Array.from({ length: 16 }, () => () => undefined)
  try {
    process.emitWarning = ((warning: unknown, ...rest: unknown[]) => {
      warnings.push(String((warning as { name?: string })?.name ?? warning))
      return (emitWarning as (...args: never[]) => void).apply(process, [warning, ...rest] as never[])
    }) as typeof process.emitWarning
    for (const each of listeners) GlobalBus.on("event", each)
  } finally {
    for (const each of listeners) GlobalBus.off("event", each)
    process.emitWarning = emitWarning
  }

  expect(warnings.filter((name) => name.includes("MaxListenersExceeded"))).toEqual([])
})
