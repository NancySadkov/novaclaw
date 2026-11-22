export * as TimerGuard from "./timer-guard"

export const OVERDUE_MS = 1_000
export const CHECK_MS = 250

export interface Rescue {
  readonly kind: "immediate" | "timeout"
  readonly overdueMs: number
  readonly pending: number
}

interface Entry {
  readonly run: () => void
  due: number
  done: boolean
}

let rescuedImmediates = 0
let rescuedTimeouts = 0
let worstOverdueMs = 0

export const stats = () => ({ rescuedImmediates, rescuedTimeouts, worstOverdueMs })

const primitiveOf = (handle: unknown): unknown => {
  if (typeof handle === "number") return handle
  if (handle !== null && typeof handle === "object" && Symbol.toPrimitive in handle) {
    try {
      return Number(handle)
    } catch {
      return undefined
    }
  }
  return undefined
}

export const install = (options: {
  readonly overdueMs?: number
  readonly checkMs?: number
  readonly onRescue?: (rescue: Rescue) => void
} = {}): (() => void) => {
  const nativeSetImmediate = globalThis.setImmediate
  const nativeClearImmediate = globalThis.clearImmediate
  const nativeSetTimeout = globalThis.setTimeout
  const nativeClearTimeout = globalThis.clearTimeout
  const nativeSetInterval = globalThis.setInterval
  const nativeClearInterval = globalThis.clearInterval
  const overdueMs = options.overdueMs ?? OVERDUE_MS
  const immediates = new Map<unknown, Entry>()
  const timeouts = new Map<unknown, Entry>()
  const timeoutIDs = new Map<unknown, unknown>()

  const forgetTimeout = (handle: unknown) => {
    timeouts.delete(handle)
    const id = primitiveOf(handle)
    if (id !== undefined) timeoutIDs.delete(id)
  }

  const guardedSetImmediate = ((callback: (...args: unknown[]) => void, ...args: unknown[]) => {
    const entry: Entry = { run: () => callback(...args), due: Date.now(), done: false }
    const handle = nativeSetImmediate(() => {
      if (entry.done) return
      entry.done = true
      immediates.delete(handle)
      entry.run()
    })
    immediates.set(handle, entry)
    return handle
  }) as typeof setImmediate
  const guardedClearImmediate = ((handle: unknown) => {
    const entry = immediates.get(handle)
    if (entry !== undefined) {
      entry.done = true
      immediates.delete(handle)
    }
    nativeClearImmediate(handle as Parameters<typeof clearImmediate>[0])
  }) as typeof clearImmediate

  const guardedSetTimeout = ((callback: unknown, delay?: number, ...args: unknown[]) => {
    if (typeof callback !== "function") return nativeSetTimeout(callback as never, delay, ...args)
    const delayMs = Math.max(0, Number(delay) || 0)
    const entry: Entry = { run: () => (callback as (...a: unknown[]) => void)(...args), due: Date.now() + delayMs, done: false }
    const handle: unknown = nativeSetTimeout(() => {
      if (entry.done) return
      entry.done = true
      forgetTimeout(handle)
      entry.run()
    }, delayMs)
    timeouts.set(handle, entry)
    const id = primitiveOf(handle)
    if (id !== undefined) timeoutIDs.set(id, handle)
    if (handle !== null && typeof handle === "object" && "refresh" in handle && typeof handle.refresh === "function") {
      const refresh = handle.refresh.bind(handle)
      ;(handle as { refresh: () => unknown }).refresh = () => {
        entry.due = Date.now() + delayMs
        if (entry.done) {
          entry.done = false
          timeouts.set(handle, entry)
          if (id !== undefined) timeoutIDs.set(id, handle)
        }
        return refresh()
      }
    }
    return handle
  }) as typeof setTimeout
  const guardedClearTimeout = ((handle: unknown) => {
    const target = timeouts.has(handle) ? handle : timeoutIDs.get(primitiveOf(handle))
    const entry = target === undefined ? undefined : timeouts.get(target)
    if (entry !== undefined) {
      entry.done = true
      forgetTimeout(target)
    }
    nativeClearTimeout(handle as Parameters<typeof clearTimeout>[0])
  }) as typeof clearTimeout

  globalThis.setImmediate = guardedSetImmediate
  globalThis.clearImmediate = guardedClearImmediate
  globalThis.setTimeout = guardedSetTimeout
  globalThis.clearTimeout = guardedClearTimeout

  const rescue = (kind: Rescue["kind"], entry: Entry, late: number, pending: number) => {
    entry.done = true
    if (kind === "immediate") rescuedImmediates++
    else rescuedTimeouts++
    worstOverdueMs = Math.max(worstOverdueMs, late)
    options.onRescue?.({ kind, overdueMs: late, pending })
    try {
      entry.run()
    } catch (error) {
      queueMicrotask(() => {
        throw error
      })
    }
  }

  const timer = nativeSetInterval(() => {
    const now = Date.now()
    for (const [handle, entry] of immediates) {
      const late = now - entry.due
      if (late < overdueMs) break
      immediates.delete(handle)
      if (!entry.done) rescue("immediate", entry, late, immediates.size)
    }
    const overdue: Array<[unknown, Entry]> = []
    for (const [handle, entry] of timeouts) if (now - entry.due >= overdueMs) overdue.push([handle, entry])
    overdue.sort((a, b) => a[1].due - b[1].due)
    for (const [handle, entry] of overdue) {
      forgetTimeout(handle)
      if (entry.done) continue
      nativeClearTimeout(handle as Parameters<typeof clearTimeout>[0])
      rescue("timeout", entry, now - entry.due, timeouts.size)
    }
  }, options.checkMs ?? CHECK_MS)
  timer.unref?.()

  return () => {
    nativeClearInterval(timer)
    if (globalThis.setImmediate === guardedSetImmediate) globalThis.setImmediate = nativeSetImmediate
    if (globalThis.clearImmediate === guardedClearImmediate) globalThis.clearImmediate = nativeClearImmediate
    if (globalThis.setTimeout === guardedSetTimeout) globalThis.setTimeout = nativeSetTimeout
    if (globalThis.clearTimeout === guardedClearTimeout) globalThis.clearTimeout = nativeClearTimeout
  }
}

let effectBeatAt = Date.now()

export const effectBeat = (): void => {
  effectBeatAt = Date.now()
}

export const effectBeatAgoMs = (now = Date.now()): number => now - effectBeatAt
