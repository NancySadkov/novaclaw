import type { ServerConnection } from "@/context/server"
import type { LocalModelStatus } from "./fs-api"
import { instanceFetch } from "./instance-fetch"

export interface ResourceUsageItem {
  readonly id: string
  readonly label: string
  readonly bytes?: number
  readonly state?: string
  readonly detail?: string
  readonly path?: string
}

export type ResourceLevel = "ok" | "warning" | "floor" | "unknown"

export interface InstanceResources {
  readonly measuredAt: number
  readonly level: ResourceLevel
  readonly memoryLevel: ResourceLevel
  readonly memory:
    | { readonly known: true; readonly usedBytes: number; readonly limitBytes: number; readonly crosscheck: string }
    | { readonly known: false; readonly reason: string }
  readonly disks: ReadonlyArray<
    | { readonly known: true; readonly path: string; readonly freeBytes: number; readonly totalBytes: number }
    | { readonly known: false; readonly path: string; readonly reason: string }
  >
  readonly ram: readonly ResourceUsageItem[]
  readonly disk: readonly ResourceUsageItem[]
  readonly localModel: LocalModelStatus
}

export interface InstancePressure {
  readonly measuredAt: number
  readonly level: ResourceLevel
  readonly memoryLevel: ResourceLevel
  readonly memory:
    | { readonly known: true; readonly usedBytes: number; readonly limitBytes: number; readonly crosscheck: string }
    | { readonly known: false; readonly reason: string }
}

export function instancePressure(server: ServerConnection.HttpBase, signal?: AbortSignal) {
  return instanceFetch<InstancePressure>(server, { route: "api/instance/pressure", signal, timeoutMs: 20_000 })
}

export function instanceResources(server: ServerConnection.HttpBase, signal?: AbortSignal) {
  return instanceFetch<InstanceResources>(server, { route: "global/resources", signal, timeoutMs: 20_000 })
}

export type DiagnosisStatus = "problem" | "warning" | "unknown" | "ok"

export interface DiagnosisSignal {
  readonly id: string
  readonly label: string
  readonly status: DiagnosisStatus
  readonly detail?: string
  readonly action?: string
}

export interface Diagnosis {
  readonly overall: DiagnosisStatus
  readonly headline: string
  readonly signals: readonly DiagnosisSignal[]
}

export function instanceDiagnosis(
  server: ServerConnection.HttpBase,
  options?: { readonly probe?: boolean; readonly signal?: AbortSignal },
) {
  return instanceFetch<Diagnosis>(server, {
    route: options?.probe === true ? "api/diagnosis?probe=provider" : "api/diagnosis",
    signal: options?.signal,
    timeoutMs: 20_000,
  })
}
