export * as ChildLiveness from "./child-liveness"

import type { ChildProcess } from "node:child_process"

export const POLL_MS = 1_000
export const CLOSE_GRACE_MS = 2_000

const runToCompletion = new WeakSet<object>()

export const markRunToCompletion = <A extends object>(command: A): A => {
  runToCompletion.add(command)
  for (const part of ["left", "right"] as const) {
    const inner = (command as Record<string, unknown>)[part]
    if (typeof inner === "object" && inner !== null) markRunToCompletion(inner)
  }
  return command
}

export const isRunToCompletion = (command: object): boolean => runToCompletion.has(command)

export const alive = (pid: number | undefined): boolean => {
  if (pid === undefined) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

export const closeOpenPipes = (proc: ChildProcess, exitKnown: boolean): number => {
  const pipes = proc.stdio.filter((pipe) => pipe !== null && pipe !== undefined && !pipe.destroyed)
  for (const pipe of pipes) {
    if (pipe === null || pipe === undefined) continue
    if (!exitKnown || !("push" in pipe) || pipe.readableEnded) {
      pipe.destroy(new Error("the child process exited but this pipe never reported closing"))
      continue
    }
    pipe.once("end", () => pipe.destroy())
    pipe.push(null)
  }
  return pipes.length
}

export interface Watch {
  readonly stop: () => void
}

export const watch = (
  proc: ChildProcess,
  exitSeen: () => boolean,
  onGone: () => void,
  options: { readonly pollMs?: number; readonly graceMs?: number; readonly now?: () => number } = {},
): Watch => {
  const now = options.now ?? Date.now
  const graceMs = options.graceMs ?? CLOSE_GRACE_MS
  let goneSince: number | undefined
  const timer = setInterval(() => {
    if (!exitSeen() && alive(proc.pid)) return
    goneSince ??= now()
    if (now() - goneSince < graceMs) return
    clearInterval(timer)
    onGone()
  }, options.pollMs ?? POLL_MS)
  timer.unref()
  return { stop: () => clearInterval(timer) }
}
