import type { ServerConnection } from "@/context/server"
import { instanceFetch } from "@/utils/instance-fetch"


export type HostMemory =
  | {
      readonly known: true
      readonly source: string
      readonly crosscheck: string
      readonly usedBytes: number
      readonly limitBytes: number
    }
  | { readonly known: false; readonly reason: string }

export interface ProcessMemoryRow {
  readonly pid: number
  readonly role: string
  readonly label: string
  readonly startedAt: number | null
  readonly bytes: number | null
}

export interface ProcessMemoryLayout {
  readonly measuredAt: number
  readonly metric: string
  readonly host: HostMemory
  readonly server: {
    readonly pid: number
    readonly rssBytes: number
    readonly heapTotalBytes: number
    readonly heapUsedBytes: number
    readonly externalBytes: number
    readonly arrayBuffersBytes: number
    readonly bytes: number | null
  }
  readonly processes: readonly ProcessMemoryRow[]
  readonly note: string
}

export function processMemory(server: ServerConnection.HttpBase) {
  return instanceFetch<ProcessMemoryLayout>(server, { route: "api/memory-layout" })
}
