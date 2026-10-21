import { GlobalBus, type GlobalEvent } from "@/bus/global"
import { Effect } from "effect"

export function waitEvent(input: { timeout: number; signal?: AbortSignal; fn: (event: GlobalEvent) => boolean }) {
  if (input.signal?.aborted) return Effect.fail(input.signal.reason ?? new Error("Request aborted"))

  return Effect.callback<void, unknown>((resume) => {
    const abort = () => {
      cleanup()
      resume(Effect.fail(input.signal?.reason ?? new Error("Request aborted")))
    }

    const handler = (event: GlobalEvent) => {
      try {
        if (!input.fn(event)) return
        cleanup()
        resume(Effect.void)
      } catch (error) {
        cleanup()
        resume(Effect.fail(error))
      }
    }

    const cleanup = () => {
      clearTimeout(timeout)
      GlobalBus.off("event", handler)
      input.signal?.removeEventListener("abort", abort)
    }

    const timeout = setTimeout(() => {
      cleanup()
      resume(Effect.fail(new Error("Timed out waiting for global event")))
    }, input.timeout)

    GlobalBus.on("event", handler)
    input.signal?.addEventListener("abort", abort, { once: true })
    return Effect.sync(cleanup)
  })
}

export function waitUntil(input: {
  readonly timeout: number
  readonly signal?: AbortSignal
  readonly fn: (event: GlobalEvent) => boolean
  readonly check: () => Effect.Effect<boolean>
}): Effect.Effect<void, unknown> {
  return Effect.suspend(() => {
    if (input.signal?.aborted) return Effect.fail(input.signal.reason ?? new Error("Request aborted"))

    const deadline = Date.now() + input.timeout
    let pending = false
    let failure: { readonly error: unknown } | undefined
    let wake: (() => void) | undefined

    const handler = (event: GlobalEvent) => {
      try {
        if (!input.fn(event)) return
      } catch (error) {
        failure ??= { error }
      }
      pending = true
      wake?.()
    }
    GlobalBus.on("event", handler)

    const park = (ms: number) =>
      Effect.callback<void, unknown>((resume) => {
        if (pending || failure) {
          resume(Effect.void)
          return
        }
        if (input.signal?.aborted) {
          resume(Effect.fail(input.signal.reason ?? new Error("Request aborted")))
          return
        }
        const release = () => {
          clearTimeout(timer)
          wake = undefined
          input.signal?.removeEventListener("abort", abort)
        }
        const abort = () => {
          release()
          resume(Effect.fail(input.signal?.reason ?? new Error("Request aborted")))
        }
        const timer = setTimeout(() => {
          release()
          resume(Effect.fail(new Error("Timed out waiting for global event")))
        }, ms)
        wake = () => {
          release()
          resume(Effect.void)
        }
        input.signal?.addEventListener("abort", abort, { once: true })
        return Effect.sync(release)
      })

    return Effect.gen(function* () {
      for (;;) {
        pending = false
        if (failure) return yield* Effect.fail(failure.error)
        if (yield* input.check()) return
        const remaining = deadline - Date.now()
        if (remaining <= 0) return yield* Effect.fail(new Error("Timed out waiting for global event"))
        yield* park(remaining)
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          wake = undefined
          GlobalBus.off("event", handler)
        }),
      ),
    )
  })
}
