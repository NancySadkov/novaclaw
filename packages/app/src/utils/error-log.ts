import { createSignal } from "solid-js"
import * as Timestamp from "@novaclaw/schema/time"


export interface ErrorLogEntry {
  readonly at: number
  readonly level: "error" | "warn" | "notice" | "uncaught" | "rejection"
  readonly text: string
}

const MAX_ENTRIES = 200
const MAX_TEXT = 2_000
export const CLIENT_LOG_BATCH_SIZE = 8
const CLIENT_LOG_RETRY_MS = 1_000

export type ClientLogSender = (entry: ErrorLogEntry) => Promise<boolean>

export function createClientLogDrain(
  options: {
    readonly soon?: (run: () => void) => void
    readonly later?: (run: () => void, milliseconds: number) => unknown
    readonly cancelLater?: (handle: unknown) => void
    readonly batchSize?: number
    readonly capacity?: number
  } = {},
) {
  const soon = options.soon ?? queueMicrotask
  const later = options.later ?? ((run, milliseconds) => setTimeout(run, milliseconds))
  const cancelLater = options.cancelLater ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const batchSize = options.batchSize ?? CLIENT_LOG_BATCH_SIZE
  const capacity = options.capacity ?? MAX_ENTRIES

  let pending: ErrorLogEntry[] = []
  let sender: ClientLogSender | undefined
  let scheduled = false
  let draining = false
  let retry: unknown

  const schedule = () => {
    if (scheduled || draining || retry !== undefined || sender === undefined || pending.length === 0) return
    scheduled = true
    soon(drain)
  }

  const drain = () => {
    scheduled = false
    if (draining || sender === undefined || pending.length === 0) return
    draining = true
    const target = sender
    const batch = pending.splice(0, batchSize)
    void Promise.allSettled(batch.map((entry) => target(entry))).then((results) => {
      const failed = batch.filter((_, index) => results[index]?.status === "rejected")
      if (failed.length > 0) pending = [...failed, ...pending].slice(-capacity)
      draining = false
      if (failed.length === 0) {
        schedule()
        return
      }
      retry = later(() => {
        retry = undefined
        schedule()
      }, CLIENT_LOG_RETRY_MS)
    })
  }

  return {
    enqueue(entry: ErrorLogEntry) {
      pending = [...pending, entry].slice(-capacity)
      schedule()
    },
    use(next: ClientLogSender | undefined) {
      sender = next
      if (retry !== undefined) {
        cancelLater(retry)
        retry = undefined
      }
      schedule()
    },
    remove(candidate: ClientLogSender) {
      if (sender === candidate) sender = undefined
    },
    pending: () => pending.length,
  }
}

const clientLogDrain = createClientLogDrain()

export function installClientLogSender(sender: ClientLogSender): () => void {
  clientLogDrain.use(sender)
  return () => clientLogDrain.remove(sender)
}

export function clientLogPayload(entry: ErrorLogEntry) {
  return {
    service: "renderer",
    level:
      entry.level === "warn" ? ("warn" as const) : entry.level === "notice" ? ("info" as const) : ("error" as const),
    message: entry.text,
    extra: {
      kind: entry.level,
      at: Timestamp.toISOString(entry.at) ?? "unknown-time",
    },
  }
}

const [entries, setEntries] = createSignal<readonly ErrorLogEntry[]>([])

export const errorLogEntries = entries

export function clearErrorLog() {
  setEntries([])
}

function toText(value: unknown): string {
  if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`
  if (typeof value === "string") return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function pushErrorLog(level: ErrorLogEntry["level"], parts: readonly unknown[]) {
  const text = parts.map(toText).join(" ").slice(0, MAX_TEXT)
  const entry: ErrorLogEntry = { at: Date.now(), level, text }
  setEntries((prev) =>
    prev.length >= MAX_ENTRIES ? [...prev.slice(prev.length - MAX_ENTRIES + 1), entry] : [...prev, entry],
  )
  try {
    clientLogDrain.enqueue(entry)
  } catch {
    // The in-memory ring remains the always-available fallback.
  }
}

export function noticeErrorLog(text: string) {
  pushErrorLog("notice", [text])
  // eslint-disable-next-line no-console
  console.info(text)
}

let installed = false
let inTap = false

export function installErrorLog() {
  if (installed || typeof window === "undefined") return
  installed = true

  window.addEventListener("error", (event) => {
    if (!(event instanceof ErrorEvent)) return
    pushErrorLog("uncaught", [event.error ?? event.message])
  })
  window.addEventListener("unhandledrejection", (event) => {
    pushErrorLog("rejection", [event.reason])
  })

  const tap =
    (level: "error" | "warn", original: (...args: unknown[]) => void) =>
    (...args: unknown[]) => {
      original.apply(console, args)
      if (inTap) return
      inTap = true
      try {
        pushErrorLog(level, args)
      } catch {
        // never let the tap break logging
      } finally {
        inTap = false
      }
    }
  // eslint-disable-next-line no-console
  console.error = tap("error", console.error.bind(console))
  // eslint-disable-next-line no-console
  console.warn = tap("warn", console.warn.bind(console))
}
