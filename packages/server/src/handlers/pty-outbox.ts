import { Effect, Queue } from "effect"

export const PTY_OUTBOX_LIMIT_BYTES = 2 * 1024 * 1024

const QUEUE_CAPACITY = 1024

export interface ByteBoundedOutbox<A> {
  readonly offerUnsafe: (item: A) => boolean
  readonly take: Effect.Effect<A>
  readonly queuedBytes: () => number
  readonly overflowed: () => boolean
}

export const makeByteBoundedOutbox = <A>(
  sizeOf: (item: A) => number,
  limitBytes = PTY_OUTBOX_LIMIT_BYTES,
): Effect.Effect<ByteBoundedOutbox<A>> =>
  Effect.gen(function* () {
    const queue = yield* Queue.bounded<A>(QUEUE_CAPACITY)
    let bytes = 0
    let overflowed = false

    const offerUnsafe = (item: A) => {
      if (overflowed) return false
      const size = sizeOf(item)
      if (!Number.isSafeInteger(size) || size < 0 || bytes + size > limitBytes) {
        overflowed = true
        return false
      }
      if (!Queue.offerUnsafe(queue, item)) {
        overflowed = true
        return false
      }
      bytes += size
      return true
    }

    return {
      offerUnsafe,
      take: Queue.take(queue).pipe(Effect.tap((item) => Effect.sync(() => (bytes -= sizeOf(item))))),
      queuedBytes: () => bytes,
      overflowed: () => overflowed,
    }
  })
