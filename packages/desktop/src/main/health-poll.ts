
export type HealthPollResult = "healthy" | "cancelled"

export type HealthPollOptions = {
  readonly probe: () => Promise<boolean>
  readonly cancelled: () => boolean
  readonly intervalMs: number
  readonly timeoutMs: number
  readonly progressedAt?: () => number | undefined
  readonly ceilingMs?: number
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function pollUntilHealthy(options: HealthPollOptions): Promise<HealthPollResult> {
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? realSleep
  const startedAt = now()
  const ceiling = startedAt + Math.max(options.timeoutMs, options.ceilingMs ?? options.timeoutMs)
  const deadline = () => Math.min(ceiling, Math.max(startedAt, options.progressedAt?.() ?? startedAt) + options.timeoutMs)

  while (true) {
    if (options.cancelled()) return "cancelled"
    await sleep(options.intervalMs)
    if (options.cancelled()) return "cancelled"
    if (await options.probe()) return "healthy"
    if (now() >= deadline())
      throw new Error(
        now() >= ceiling
          ? `health check did not pass within ${ceiling - startedAt}ms, the most startup work may take, and the subject is still alive`
          : `health check did not pass within ${options.timeoutMs}ms of the last sign of progress and the subject is still alive`,
      )
  }
}
