export type Channel = "dev" | "beta" | "prod"

export const CHANNELS: readonly Channel[] = ["dev", "beta", "prod"]

export function channelConfigured(): boolean {
  const raw = process.env["NOVACLAW_CHANNEL"]
  return raw !== undefined && raw !== ""
}

export function resolveChannel(raw: string | undefined = process.env["NOVACLAW_CHANNEL"]): Channel {
  if (raw === undefined || raw === "") return "dev"
  if (raw === "latest") return "prod"
  if (raw === "dev" || raw === "beta" || raw === "prod") return raw
  throw new Error(
    `NOVACLAW_CHANNEL=${JSON.stringify(raw)} is not a channel. Use one of ${CHANNELS.join(", ")} ` +
      `(or "latest", an alias for prod), or leave it unset for dev. The channel picks the app id, the ` +
      `instance data directory and the database filename, so it is never guessed.`,
  )
}
