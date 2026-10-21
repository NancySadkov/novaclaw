import type { ServerConnection } from "@/context/server"
import { instanceFetchList } from "@/utils/instance-fetch"

export interface LoadedPlugin {
  readonly id: string
  readonly capabilities?: readonly string[]
  readonly source: "internal" | "external"
}

export function loadedPlugins(server: ServerConnection.HttpBase, directory: string) {
  return instanceFetchList<LoadedPlugin>(server, { route: "api/plugin", directory }, "loaded plugins")
}
