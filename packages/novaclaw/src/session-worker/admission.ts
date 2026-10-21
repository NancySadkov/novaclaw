export * as SessionWorkerAdmission from "./admission"

import { Deferred, Effect } from "effect"
import { WorkerBudget } from "@/storage/worker-budget"

const MIB = 1024 * 1024

export const SOURCE_RESERVATION_BYTES = 3072 * MIB

export const PACKAGED_RESERVATION_BYTES = 1280 * MIB

export const reservationBytes = (workerPath: string) =>
  workerPath.endsWith(".ts") ? SOURCE_RESERVATION_BYTES : PACKAGED_RESERVATION_BYTES

export const MIN_CONCURRENT_WORKERS = 2

export const capacity = (
  fleetBytes = WorkerBudget.fleetLimitBytes(),
  reservedBytes = PACKAGED_RESERVATION_BYTES,
): number => Math.max(MIN_CONCURRENT_WORKERS, Math.floor(fleetBytes / reservedBytes))

export const UNBOUNDED_CAPACITY = Number.MAX_SAFE_INTEGER

export interface Input {
  readonly sessionID: string
  readonly priority: "governing" | "interactive" | "batch"
}

const PRIORITY_RANK: Record<Input["priority"], number> = {
  governing: 0,
  interactive: 1,
  batch: 2,
}

export interface Snapshot {
  readonly capacity: number
  readonly active: readonly string[]
  readonly waitingGoverning: readonly string[]
  readonly waitingInteractive: readonly string[]
  readonly waitingBatch: readonly string[]
}

interface Lease {
  readonly id: number
  readonly sessionID: string
  readonly priority: Input["priority"]
}

interface Waiter {
  readonly input: Input
  readonly deferred: Deferred.Deferred<Lease>
  granted?: Lease
}

export const make = (options?: {
  readonly fleetBytes?: number
  readonly capacity?: number
  readonly reservationBytes?: number
}) =>
  Effect.sync(() => {
    const limit =
      options?.capacity !== undefined || options?.fleetBytes !== undefined
        ? Math.max(1, options.capacity ?? capacity(options.fleetBytes, options.reservationBytes))
        : UNBOUNDED_CAPACITY
    const reserveGoverning = limit >= 4 ? 1 : 0
    const reserveInteractive = limit >= 4 ? 1 : 0
    const reserveBatch = limit >= 4 ? 1 : 0
    const batchLimit = limit - reserveGoverning - reserveInteractive
    const nonGoverningLimit = limit - reserveGoverning
    const active = new Map<number, Lease>()
    const waiting: Waiter[] = []
    let sequence = 0

    const count = (priority: Input["priority"], releasing?: Lease) =>
      [...active.values()].filter((lease) => lease !== releasing && lease.priority === priority).length

    const batchWaiting = (releasing?: Lease) =>
      reserveBatch > 0 &&
      count("batch", releasing) < batchLimit &&
      waiting.some((waiter) => waiter.input.priority === "batch")

    const canAdmit = (input: Input, releasing?: Lease) => {
      const occupied = active.size - Number(releasing !== undefined)
      if (occupied >= limit) return false
      if (input.priority === "governing") return true
      const nonGoverning = occupied - count("governing", releasing)
      if (nonGoverning >= nonGoverningLimit) return false
      if (input.priority === "interactive")
        return nonGoverning < nonGoverningLimit - (batchWaiting(releasing) ? reserveBatch : 0)
      return count("batch", releasing) < batchLimit
    }

    const nextIndex = () => {
      for (const priority of ["governing", "interactive", "batch"] as const) {
        const index = waiting.findIndex((waiter) => waiter.input.priority === priority && canAdmit(waiter.input))
        if (index >= 0) return index
      }
      return -1
    }

    const drain = () => {
      while (active.size < limit && waiting.length > 0) {
        const index = nextIndex()
        if (index < 0) return
        const [waiter] = waiting.splice(index, 1)
        const lease = { id: ++sequence, sessionID: waiter.input.sessionID, priority: waiter.input.priority }
        active.set(lease.id, lease)
        waiter.granted = lease
        Deferred.doneUnsafe(waiter.deferred, Effect.succeed(lease))
      }
    }

    const acquire = (input: Input, restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>) =>
      Effect.suspend((): Effect.Effect<Lease> => {
        if (canAdmit(input)) {
          const lease = { id: ++sequence, sessionID: input.sessionID, priority: input.priority }
          active.set(lease.id, lease)
          return Effect.succeed(lease)
        }
        const waiter: Waiter = { input, deferred: Deferred.makeUnsafe<Lease>() }
        waiting.push(waiter)
        return restore(Deferred.await(waiter.deferred)).pipe(
          Effect.onInterrupt(() =>
            Effect.suspend(() => {
              const index = waiting.indexOf(waiter)
              if (index >= 0) waiting.splice(index, 1)
              return waiter.granted === undefined ? Effect.void : release(waiter.granted)
            }),
          ),
        )
      })

    const release = (lease: Lease) =>
      Effect.sync(() => {
        if (!active.delete(lease.id)) return
        drain()
      })

    const reprioritize = (sessionID: string, priority: Input["priority"]) => {
      for (const [id, lease] of active)
        if (lease.sessionID === sessionID && lease.priority !== priority) active.set(id, { ...lease, priority })
      for (let index = 0; index < waiting.length; index++) {
        const waiter = waiting[index]!
        if (waiter.input.sessionID !== sessionID || waiter.input.priority === priority) continue
        waiting[index] = { ...waiter, input: { ...waiter.input, priority } }
      }
      drain()
    }

    return {
      capacity: limit,
      reprioritize,
      shouldYield: (sessionID: string) => {
        const lease = [...active.values()].find((lease) => lease.sessionID === sessionID)
        if (lease === undefined) return false
        return waiting.some(
          (waiter) => PRIORITY_RANK[waiter.input.priority] < PRIORITY_RANK[lease.priority] && canAdmit(waiter.input, lease),
        )
      },
      run: <A, E, R>(input: Input, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
        Effect.uninterruptibleMask((restore) =>
          acquire(input, restore).pipe(
            Effect.flatMap((lease) => restore(effect).pipe(Effect.ensuring(release(lease)))),
          ),
        ),
      snapshot: (): Snapshot => ({
        capacity: limit,
        active: [...active.values()].map((lease) => lease.sessionID),
        waitingGoverning: waiting
          .filter((waiter) => waiter.input.priority === "governing")
          .map((waiter) => waiter.input.sessionID),
        waitingInteractive: waiting
          .filter((waiter) => waiter.input.priority === "interactive")
          .map((waiter) => waiter.input.sessionID),
        waitingBatch: waiting
          .filter((waiter) => waiter.input.priority === "batch")
          .map((waiter) => waiter.input.sessionID),
      }),
    }
  })
