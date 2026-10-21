import { describe, expect, test } from "bun:test"
import { Cause, Effect, Exit } from "effect"
import { SessionComponentRegistry } from "../component-registry"

describe("the goal's AUTHORITY", () => {
  const write = (system: boolean) =>
    Exit.isSuccess(Effect.runSyncExit((SessionComponentRegistry.GoalDefinition.validateWrite as Function)({ system })))

  test("🔴 an agent write is REFUSED, and a host write is allowed", () => {
    expect(write(false)).toBe(false)
    expect(write(true)).toBe(true)
  })

  test("the refusal names the authority rule, not just a failure", () => {
    const exit = Effect.runSyncExit(
      (SessionComponentRegistry.GoalDefinition.validateWrite as Function)({
        system: false,
      }),
    )
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      const message = Cause.pretty(exit.cause)
      expect(message).toContain("superior officer")
      expect(message).toContain("not by the agent")
    }
  })

  test("CLEARING carries the same gate — the second door onto the same escalation", () => {
    const remove = (system: boolean) =>
      Exit.isSuccess(
        Effect.runSyncExit((SessionComponentRegistry.GoalDefinition.validateRemove as Function)({ system })),
      )
    expect(remove(false)).toBe(false)
    expect(remove(true)).toBe(true)
  })
})
