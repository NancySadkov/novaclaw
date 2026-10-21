export * as WorkerBudget from "./worker-budget"

import type { Reading } from "@novaclaw/core/util/process-commit"
import os from "node:os"

const GIB = 1024 * 1024 * 1024
const MIB = 1024 * 1024

export const configuredWorkerLimitBytes = (stored: unknown): number | undefined => {
  const storage = (stored as { readonly storage?: { readonly worker_memory_limit_mib?: unknown } } | undefined)?.storage
  const mib = storage?.worker_memory_limit_mib
  if (typeof mib !== "number" || !Number.isSafeInteger(mib) || mib <= 0) return undefined
  return mib * MIB
}

export const fleetLimitBytes = (budgetBytes = os.totalmem()): number =>
  Math.max(2 * GIB, Math.floor(budgetBytes / 3))


export interface Limits {
  readonly perWorkerBytes: number
  readonly fleetBytes: number
  readonly consecutiveSamples: number
}

export type Breach = "per-worker" | "fleet"

export type Decision =
  | { readonly action: "none" }
  | {
      readonly action: "warn"
      readonly breach: Breach
      readonly reason: string
      readonly limitBytes: number
      readonly pid?: number | undefined
    }
  | {
      readonly action: "shed"
      readonly breach: Breach
      readonly pid: number
      readonly reason: string
      readonly limitBytes: number
    }

const mib = (bytes: number) => Math.round(bytes / (1024 * 1024))

const heaviest = (readings: ReadonlyArray<Reading>): Reading | undefined =>
  readings.reduce<Reading | undefined>(
    (worst, r) => (worst === undefined || r.bytes > worst.bytes ? r : worst),
    undefined,
  )

export const decide = (input: {
  readonly readings: ReadonlyArray<Reading>
  readonly streak: number
  readonly limits: Limits
}): Decision => {
  const { readings, limits } = input
  if (readings.length === 0) return { action: "none" }

  const total = readings.reduce((sum, r) => sum + r.bytes, 0)
  const worst = heaviest(readings)
  const overWorker = worst !== undefined && worst.bytes > limits.perWorkerBytes ? worst : undefined
  const overFleet = total > limits.fleetBytes

  if (overWorker === undefined && !overFleet) return { action: "none" }

  const breach: Breach = overWorker !== undefined ? "per-worker" : "fleet"
  const limitBytes = overWorker !== undefined ? limits.perWorkerBytes : limits.fleetBytes
  const reason =
    overWorker !== undefined
      ? `session worker ${overWorker.pid} holds ${mib(overWorker.bytes)} MiB against a ${mib(limits.perWorkerBytes)} MiB ceiling`
      : `${readings.length} session workers hold ${mib(total)} MiB together against a ${mib(limits.fleetBytes)} MiB ceiling`

  if (input.streak + 1 < limits.consecutiveSamples)
    return { action: "warn", breach, reason, limitBytes, ...(overWorker === undefined ? {} : { pid: overWorker.pid }) }

  const target = overWorker ?? worst
  if (target === undefined) return { action: "warn", breach, reason, limitBytes }
  return { action: "shed", breach, pid: target.pid, reason, limitBytes }
}
