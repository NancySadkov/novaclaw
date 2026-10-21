export * as CommunityAddress from "./address"


export const isAnnounceable = (address: string): boolean => splitAnnounce(address) !== undefined

export const splitAnnounce = (address: string): { host: string; port: number } | undefined => {
  const trimmed = address.trim()
  if (trimmed === "") return undefined

  const bracketed = /^\[([0-9A-Fa-f:.]+)\]:(\d{1,5})$/.exec(trimmed)
  const plain = /^([A-Za-z0-9._-]+):(\d{1,5})$/.exec(trimmed)
  const match = bracketed ?? plain
  if (match === null) return undefined

  const host = match[1]!
  const port = Number(match[2]!)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return undefined
  if (bracketed !== null && !host.includes(":")) return undefined
  return { host, port }
}

