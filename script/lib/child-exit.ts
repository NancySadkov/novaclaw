import type { ChildProcess } from "node:child_process"

export const STDIO_DRAIN_GRACE_MS = 2_000

export interface ChildOutcome {
  readonly status: number | null
  readonly drained: boolean
  readonly errno?: string
}

export function awaitChildExit(child: ChildProcess, graceMs: number = STDIO_DRAIN_GRACE_MS): Promise<ChildOutcome> {
  return new Promise<ChildOutcome>((resolve) => {
    let settled = false
    const settle = (outcome: ChildOutcome) => {
      if (settled) return
      settled = true
      resolve(outcome)
    }
    child.once("error", (error) =>
      settle({ status: null, drained: true, errno: (error as NodeJS.ErrnoException).code ?? error.message }),
    )
    child.once("close", (code) => settle({ status: code, drained: true }))
    child.once("exit", (code) => {
      const timer = setTimeout(() => settle({ status: code, drained: false }), graceMs)
      timer.unref?.()
    })
  })
}
