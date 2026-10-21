import { describe, expect, test } from "bun:test"
import { Cause, Effect, Exit, Fiber } from "effect"
import { describeSidecarFailure } from "./boot"

describe("sidecar health failures are named", () => {
  test("a health wait that never completes is reported as a timeout", async () => {
    const exit = await Effect.runPromiseExit(Effect.never.pipe(Effect.timeout("10 millis")))
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return

    const failure = describeSidecarFailure(exit.cause, "health")
    expect(failure.kind).toBe("timeout")
    expect(failure.code).toBe("sidecar.health.timeout")
    expect(failure.summary).toContain("did not pass its health check in time")
  })

  test("a startup-stage timeout is NOT described as a health-check failure", async () => {
    const exit = await Effect.runPromiseExit(Effect.never.pipe(Effect.timeout("10 millis")))
    if (Exit.isSuccess(exit)) return

    const failure = describeSidecarFailure(exit.cause, "startup")
    expect(failure.kind).toBe("timeout")
    expect(failure.code).toBe("sidecar.startup.timeout")
    expect(failure.summary).toBe("The local server did not finish starting in time.")
    expect(failure.summary).not.toContain("health")
  })

  test("a startup-stage error names the stage it actually failed in", async () => {
    const exit = await Effect.runPromiseExit(
      Effect.fail(new Error("listen EADDRINUSE: address already in use 127.0.0.1:4096")),
    )
    if (Exit.isSuccess(exit)) return

    const failure = describeSidecarFailure(exit.cause, "startup")
    expect(failure.code).toBe("sidecar.startup.failed")
    expect(failure.summary).toBe(
      "The local server could not be started: listen EADDRINUSE: address already in use 127.0.0.1:4096",
    )
    expect(failure.summary).not.toContain("health")
  })

  test("a sidecar that exits mid-startup is caught and its reason survives", async () => {
    const logged: Array<{ kind: string; summary: string }> = []
    const crash = new Error("Sidecar exited before health check passed with code 3221225477")

    const exit = await Effect.runPromiseExit(
      Effect.tryPromise({ try: () => Promise.reject(crash), catch: (error) => error }).pipe(
        Effect.timeout("30 seconds"),
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            const failure = describeSidecarFailure(cause, "health")
            logged.push({ kind: failure.kind, summary: failure.summary })
          }),
        ),
      ),
    )

    expect(Exit.isSuccess(exit)).toBe(true)
    expect(logged).toHaveLength(1)
    expect(logged[0].kind).toBe("error")
    expect(logged[0].summary).toContain("3221225477")
  })

  test("an interrupted health wait is not reported as a crash", async () => {
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(Effect.never)
        yield* Fiber.interrupt(fiber)
        return yield* Fiber.await(fiber)
      }),
    )
    expect(Exit.isSuccess(exit)).toBe(true)
    if (Exit.isFailure(exit)) return

    const inner = exit.value
    expect(Exit.isFailure(inner)).toBe(true)
    if (Exit.isSuccess(inner)) return
    expect(describeSidecarFailure(inner.cause).kind).toBe("interrupted")
  })

  test("Effect.catch does NOT see a rejected Effect.promise — the shape that hid the crash", async () => {
    let handled = false
    const exit = await Effect.runPromiseExit(
      Effect.promise(() => Promise.reject(new Error("boom"))).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            handled = true
          }),
        ),
      ),
    )

    expect(handled).toBe(false)
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    expect(Cause.hasDies(exit.cause)).toBe(true)
  })

  test("Effect.catchCause DOES see it — the shape that replaced it", async () => {
    let handled = false
    const exit = await Effect.runPromiseExit(
      Effect.promise(() => Promise.reject(new Error("boom"))).pipe(
        Effect.catchCause(() =>
          Effect.sync(() => {
            handled = true
          }),
        ),
      ),
    )

    expect(handled).toBe(true)
    expect(Exit.isSuccess(exit)).toBe(true)
  })
})
