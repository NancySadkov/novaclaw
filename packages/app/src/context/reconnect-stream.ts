export type ReconnectStreamState = "connected" | "reconnecting"

const STABLE_STREAM_MS = 30_000

export function waitForStreamRetry(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener("abort", finish, { once: true })
  })
}

export interface ReconnectStreamOptions<T> {
  active: () => boolean
  open: (signal: AbortSignal) => Promise<AsyncIterable<T>>
  recover: (signal: AbortSignal) => Promise<void>
  accept: (event: T) => void | Promise<void>
  wait: (ms: number, signal?: AbortSignal) => Promise<void>
  delay: (failure: number) => number
  state: (status: ReconnectStreamState, attempt: number) => void
  attemptStarted?: (attempt: AbortController) => void
  attemptFinished?: (attempt: AbortController) => void
  failed?: (error: unknown, signal: AbortSignal) => void
  now?: () => number
  retryNow?: () => AbortSignal | undefined
}

async function waitUnlessStale(
  delayMs: number,
  stale: AbortSignal | undefined,
  wait: (ms: number, signal?: AbortSignal) => Promise<void>,
): Promise<boolean> {
  if (stale === undefined) {
    await wait(delayMs)
    return false
  }
  const release = new AbortController()
  const cut = () => release.abort()
  if (stale.aborted) cut()
  else stale.addEventListener("abort", cut, { once: true })
  try {
    await wait(delayMs, release.signal)
  } finally {
    stale.removeEventListener("abort", cut)
  }
  return stale.aborted
}

export async function runReconnectingStream<T>(options: ReconnectStreamOptions<T>) {
  let failures = 0
  let spentWindow: AbortSignal | undefined
  const now = options.now ?? Date.now

  while (options.active()) {
    const attempt = new AbortController()
    options.attemptStarted?.(attempt)
    let establishedAt: number | undefined
    try {
      const stream = await options.open(attempt.signal)
      let received = false
      for await (const event of stream) {
        if (!options.active()) return
        attempt.signal.throwIfAborted()
        if (!received) {
          received = true
          try {
            await options.recover(attempt.signal)
          } catch (recoveryError) {
            if (!options.active()) return
            options.failed?.(recoveryError, attempt.signal)
          }
          if (!options.active()) return
          attempt.signal.throwIfAborted()
          establishedAt = now()
          options.state("connected", 0)
        }
        await options.accept(event)
      }
    } catch (error) {
      options.failed?.(error, attempt.signal)
    } finally {
      attempt.abort()
      options.attemptFinished?.(attempt)
    }

    if (!options.active()) return
    if (establishedAt !== undefined && now() - establishedAt >= STABLE_STREAM_MS) failures = 0
    const displayAttempt = failures + 1
    options.state("reconnecting", displayAttempt)
    const delayMs = options.delay(failures++)
    const offered = options.retryNow?.()
    const stale = offered === undefined || offered === spentWindow ? undefined : offered
    if (await waitUnlessStale(delayMs, stale, options.wait)) {
      failures = 0
      spentWindow = stale
    }
  }
}
