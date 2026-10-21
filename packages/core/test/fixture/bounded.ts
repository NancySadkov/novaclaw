import { Effect, Fiber } from "effect"

export async function runBounded<A, E>(
  effect: Effect.Effect<A, E, never>,
  options: { ms: number; label: string },
): Promise<A> {
  const fiber = Effect.runFork(effect)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Effect.runPromise(Fiber.join(fiber)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${options.label} — still running after ${options.ms}ms`)),
          options.ms,
        )
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        Effect.runPromise(Fiber.interrupt(fiber)).then(
          () => undefined,
          () => undefined,
        ),
        new Promise<void>((resolve) => {
          graceTimer = setTimeout(resolve, INTERRUPT_GRACE_MS)
        }),
      ])
    } finally {
      if (graceTimer !== undefined) clearTimeout(graceTimer)
    }
  }
}

const INTERRUPT_GRACE_MS = 1_000
