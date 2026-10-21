export * as UserProfile from "./user-profile"


export interface Config {
  readonly enabled?: boolean
  readonly name?: string
  readonly about?: string
}

export function resolve(config: Config | undefined, options?: { fallbackName?: string }): string | undefined {
  const name = config?.name?.trim() || options?.fallbackName?.trim() || undefined
  const about = config?.about?.trim() || undefined
  if (!name && !about) return undefined
  const lines = ["About your user:"]
  if (name) lines.push(`- Name: ${name}`)
  if (about) lines.push(`- Background: ${about}`)
  return lines.join("\n")
}
