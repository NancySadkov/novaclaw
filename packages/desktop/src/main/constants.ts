type Channel = "dev" | "beta" | "prod"
const raw = import.meta.env.NOVACLAW_CHANNEL
export const CHANNEL: Channel = raw === "dev" || raw === "beta" || raw === "prod" ? raw : "dev"

export const THEME_PRELOAD_SHA256: string = import.meta.env.NOVACLAW_THEME_PRELOAD_SHA256 ?? ""
