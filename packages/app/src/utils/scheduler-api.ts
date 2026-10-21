import type { ServerConnection } from "@/context/server"
import { instanceFetch } from "@/utils/instance-fetch"


export interface SchedulerDevice {
  readonly deviceKey: string
  readonly concurrency?: number
  readonly minRunMs: number
  readonly locality?: "local" | "lan" | "remote"
  readonly inFlightInteractive: readonly string[]
  readonly inFlightBatch: readonly string[]
  readonly inFlightMidTurn?: readonly string[]
  readonly waiting: readonly string[]
  readonly inFlightHoldMs?: Readonly<Record<string, number>>
  readonly queue?: readonly string[]
}

export interface SchedulerSnapshot {
  readonly devices: readonly SchedulerDevice[]
  readonly models: readonly SchedulerModel[]
}

export interface SchedulerModelRecovery {
  readonly failures: number
  readonly next: number
  readonly reason?: string
}

export interface SchedulerModel {
  readonly key: string
  readonly label: string
  readonly assigned: boolean
  readonly officers: readonly string[]
  readonly state: "idle" | "connecting" | "generating" | "retrying"
  readonly recovery?: SchedulerModelRecovery
}

export function schedulerSnapshot(server: ServerConnection.HttpBase, input: { directory: string }) {
  return instanceFetch<SchedulerSnapshot>(server, { route: "scheduler/snapshot", directory: input.directory })
}
