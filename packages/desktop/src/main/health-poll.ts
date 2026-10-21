
export type HealthPollResult = "healthy" | "cancelled"

export type HealthPollOptions = {
  readonly probe: () => Promise<boolean>
  readonly cancelled: () => boolean
  readonly intervalMs: number
  readonly timeoutMs: number
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function pollUntilHealthy(options: HealthPollOptions): Promise<HealthPollResult> {
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? realSleep
  const deadline = now() + options.timeoutMs

  while (true) {
    if (options.cancelled()) return "cancelled"
    await sleep(options.intervalMs)
    if (options.cancelled()) return "cancelled"
    if (await options.probe()) return "healthy"
    if (now() >= deadline)
      throw new Error(`health check did not pass within ${options.timeoutMs}ms and the subject is still alive`)
  }
}
