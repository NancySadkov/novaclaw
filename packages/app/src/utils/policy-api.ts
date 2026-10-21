import type { ServerConnection } from "@/context/server"
import { instanceFetch } from "./instance-fetch"

export interface InstalledPolicy {
  readonly id: string
  readonly describe: string
  readonly alwaysOn: boolean
  readonly safetyCritical: boolean
  readonly enabled: boolean
}

export interface PolicyState {
  readonly installed: readonly InstalledPolicy[]
  readonly requested: readonly string[]
  readonly missing: readonly string[]
  readonly disabledButRequested: readonly string[]
  readonly file?: string
}

export function policyState(server: ServerConnection.HttpBase, directory: string, signal?: AbortSignal) {
  return instanceFetch<PolicyState>(server, { route: "api/policy", directory, directoryVia: "header", signal })
}
