import type { ServerConnection } from "@/context/server"
import { instanceFetch } from "./instance-fetch"

export interface InstanceIdentity {
  readonly instanceID: string
  readonly networkID: string
}

export interface IdentityBackup {
  readonly version: 1
  readonly id: string
  readonly networkID: string
  readonly secretKey: string
}

export function instanceIdentity(server: ServerConnection.HttpBase, options?: { readonly signal?: AbortSignal }) {
  return instanceFetch<InstanceIdentity & { readonly healthy: boolean }>(server, {
    route: "global/health",
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
  })
}

export function instanceIdentityBackup(server: ServerConnection.HttpBase) {
  return instanceFetch<IdentityBackup>(server, { route: "api/identity/backup", method: "POST" })
}

export function instanceIdentityRestore(
  server: ServerConnection.HttpBase,
  backup: IdentityBackup,
  options?: { readonly replace?: boolean },
) {
  return instanceFetch<{ readonly id: string; readonly networkID: string }>(server, {
    route: "api/identity/restore",
    method: "POST",
    body: { backup, ...(options?.replace === undefined ? {} : { replace: options.replace }) },
  })
}
