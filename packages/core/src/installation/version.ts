import { VERSION } from "./version.gen"

declare global {
  const NOVACLAW_CHANNEL: string
}

export const InstallationVersion = VERSION

export const InstallationChannel = typeof NOVACLAW_CHANNEL === "string" ? NOVACLAW_CHANNEL : "local"
export const InstallationLocal = InstallationChannel === "local"
