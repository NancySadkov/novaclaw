export * as StartupProgress from "./startup-progress"

export const MARK = "[startup] progress"
export const HEADER = "x-novaclaw-starting"
export const STATUS = 503

export interface State {
  readonly step: string
  readonly since: number
  readonly at: number
}

const startedAt = Date.now()
let current: State = { step: "starting", since: startedAt, at: startedAt }

export const line = (what: string): string => `${MARK} ${what.replace(/\s+/g, " ").trim()}`

export const beat = (what: string): void => {
  current = { step: what.replace(/\s+/g, " ").trim(), since: startedAt, at: Date.now() }
  process.stdout.write(`${line(what)}\n`)
}

export const state = (): State => current

export const isBeat = (text: string): boolean => text.includes(MARK)

export const body = (now = Date.now()) => ({
  healthy: false,
  starting: true,
  step: current.step,
  startedSecondsAgo: Math.round((now - current.since) / 1000),
  lastProgressSecondsAgo: Math.round((now - current.at) / 1000),
})

export const YIELD_MS = 5

export const yieldToReplies = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, YIELD_MS))
