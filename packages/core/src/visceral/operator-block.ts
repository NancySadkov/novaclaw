export * as OperatorBlock from "./operator-block"

export const MAX_MINUTES = 60

const until = new Map<string, number>()

export const minutesOf = (written: string): number | undefined => {
  const match = /^\s*(\d+)\s*(m|min|mins|minutes?|h|hours?)?\s*$/i.exec(written)
  if (match === null) return undefined
  const count = Number(match[1])
  const minutes = /^h/i.test(match[2] ?? "") ? count * 60 : count
  return minutes >= 1 ? minutes : undefined
}

export const block = (agent: string, minutes: number, now: number): number => {
  const end = now + Math.min(minutes, MAX_MINUTES) * 60_000
  until.set(agent, end)
  return end
}

export const blockedUntil = (agent: string, now: number): number | undefined => {
  const end = until.get(agent)
  if (end === undefined) return undefined
  if (end > now) return end
  until.delete(agent)
  return undefined
}

export const lift = (agent: string): void => {
  until.delete(agent)
}

const clockOf = (at: number): string => {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}

export const refusalOf = (end: number): string =>
  `This colleague put you in a timeout until ${clockOf(end)}, so your message was not delivered. It ends by itself; write again after ${clockOf(end)}.`
