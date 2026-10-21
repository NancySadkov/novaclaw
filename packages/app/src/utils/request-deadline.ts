export const SESSION_REQUEST_TIMEOUT_MS = 30_000

export class RequestDeadlineError extends Error {
  override readonly name = "TimeoutError"

  constructor(label: string, timeoutMs: number) {
    super(
      `${label} timed out after ${Math.ceil(timeoutMs / 1_000)} seconds. Check the instance connection and try again.`,
    )
  }
}

export async function withRequestDeadline<T>(input: {
  readonly label: string
  readonly run: (signal: AbortSignal) => Promise<T>
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}): Promise<T> {
  input.signal?.throwIfAborted()
  const timeoutMs = input.timeoutMs ?? SESSION_REQUEST_TIMEOUT_MS
  const controller = new AbortController()
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => {
      controller.abort(input.signal?.reason)
      reject(controller.signal.reason)
    }
    input.signal?.addEventListener("abort", abort, { once: true })
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new RequestDeadlineError(input.label, timeoutMs)
      controller.abort(error)
      reject(error)
    }, timeoutMs)
  })
  try {
    return await Promise.race([input.run(controller.signal), timeout, cancelled])
  } finally {
    if (timer) clearTimeout(timer)
    input.signal?.removeEventListener("abort", abort)
  }
}
