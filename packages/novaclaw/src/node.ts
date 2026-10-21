import { ServerLaunchCredential } from "@novaclaw/core/server-launch-credential"
import { OwnedProcesses } from "@novaclaw/core/util/owned-processes"

export { Config } from "@/config/config"
export { Server } from "./server/server"
export { Database } from "@novaclaw/core/database/database"

export function configureServerLaunchCredential(input: { readonly password?: string; readonly username?: string }) {
  ServerLaunchCredential.clear()
  ServerLaunchCredential.set(input)
}

export const killOwnedProcesses = (): Promise<void> => OwnedProcesses.killAll()
