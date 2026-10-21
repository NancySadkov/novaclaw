import type { ServerConnection } from "@/context/server"
import { instanceFetch } from "@/utils/instance-fetch"

export interface DiscoveredInstance {
  readonly name: string
  readonly url: string
  readonly instanceID?: string
  readonly version?: string
  readonly self: boolean
}

export async function discoverInstances(server: ServerConnection.HttpBase): Promise<DiscoveredInstance[]> {
  const body = await instanceFetch<{ instances?: DiscoveredInstance[] }>(server, { route: "global/discovery" })
  return body.instances ?? []
}
