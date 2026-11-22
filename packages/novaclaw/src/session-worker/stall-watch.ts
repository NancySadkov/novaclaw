export * as StallWatch from "./stall-watch"

import { Worker } from "node:worker_threads"
import { appendFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { writeHeapSnapshot as writeV8HeapSnapshot } from "node:v8"
import { StallLabel } from "@novaclaw/core/util/stall-label"

export const RECORD_FILE = "worker-stalls.jsonl"

export const TICK_MS = 250
export const STALL_REPORT_MS = [3_000, 10_000, 30_000, 55_000] as const
export const WRITE_BACKLOG_MS = 5_000
export const WAKE_MS = 2_000
export const WEDGED_AFTER_WAKE_MS = 60_000

export interface Input {
  readonly file: string
  readonly sessionID: string
  readonly attemptID: string
  readonly tickMs?: number
  readonly wedgedAfterWakeMs?: number
  readonly onWedged?: () => void
}

export interface Record {
  readonly kind: "stall" | "recovered" | "write-backlog" | "wedged" | "wedged-detail" | "quiet" | "timer-rescued" | "fiber-reentered"
  readonly at: number
  readonly pid: number
  readonly sessionID: string
  readonly attemptID: string
  readonly silentMs?: number
  readonly current?: { readonly label: string; readonly forMs: number }
  readonly last?: { readonly label: string; readonly agoMs: number }
  readonly phase?: { readonly label: string; readonly forMs: number }
  readonly pendingWrites?: number
  readonly oldestPendingMs?: number
  readonly wakeups?: number
  readonly pendingRPC?: readonly string[]
  readonly phases?: readonly string[]
  readonly spans?: readonly { readonly name: string; readonly ageMs: number; readonly path: string }[]
  readonly quietMs?: number
  readonly connectionHeldBy?: readonly { readonly since: number; readonly path: string }[]
  readonly effectBeatAgoMs?: number
  readonly rescued?: { readonly rescuedImmediates: number; readonly rescuedTimeouts: number; readonly worstOverdueMs: number }
  readonly timer?: "immediate" | "timeout"
  readonly overdueMs?: number
  readonly heapSnapshot?: string
  readonly reentry?: { readonly span?: string; readonly path?: string; readonly stack: string }
}

export const writeHeapSnapshot = (directory: string, pid: number): string | undefined => {
  try {
    const file = path.join(directory, `worker-heap-${pid}-${Date.now()}.heapsnapshot`)
    const bun = (globalThis as { Bun?: { generateHeapSnapshot?: (format: "v8") => string } }).Bun
    if (bun?.generateHeapSnapshot !== undefined) {
      writeFileSync(file, bun.generateHeapSnapshot("v8"))
      return file
    }
    return writeV8HeapSnapshot(file)
  } catch {
    return undefined
  }
}

export const QUIET_MS = 120_000
export const QUIET_CHECK_MS = 15_000

export const watchQuiet = (input: {
  readonly quietMs?: number
  readonly checkMs?: number
  readonly report: (quietMs: number) => void
}): (() => void) => {
  let reportedFor: number | undefined
  const timer = setInterval(() => {
    const since = StallLabel.workedAt()
    const quietMs = Date.now() - since
    if (StallLabel.waiting() || quietMs < (input.quietMs ?? QUIET_MS)) return
    if (reportedFor === since) return
    reportedFor = since
    input.report(quietMs)
  }, input.checkMs ?? QUIET_CHECK_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}

export const appendDetail = (file: string, record: Record): void => {
  const line = JSON.stringify(record)
  try {
    appendFileSync(file, `${line}\n`)
  } catch {}
  try {
    process.stderr.write(`[stall] ${line}\n`)
  } catch {}
}

export const THREAD_SOURCE = [
  'const { workerData, parentPort } = require("node:worker_threads")',
  'const { appendFileSync } = require("node:fs")',
  "const data = workerData",
  "const layout = data.layout",
  "const meta = new Float64Array(data.shared, 0, layout.metaSlots)",
  "const bytes = new Uint8Array(data.shared)",
  "const decoder = new TextDecoder()",
  "const NL = String.fromCharCode(10)",
  "function label(offset) {",
  "  const room = bytes.slice(offset, offset + layout.labelBytes)",
  "  const end = room.indexOf(0)",
  "  return decoder.decode(room.subarray(0, end < 0 ? room.length : end))",
  "}",
  "function append(record) {",
  "  const line = JSON.stringify(record)",
  "  try { appendFileSync(data.file, line + NL) } catch {}",
  '  try { process.stderr.write("[stall] " + line + NL) } catch {}',
  "}",
  "function describe(kind, now, silentMs) {",
  "  const record = { kind, at: now, pid: data.pid, sessionID: data.sessionID, attemptID: data.attemptID }",
  "  if (silentMs !== undefined) record.silentMs = silentMs",
  "  if (meta[layout.currentActive] === 1) record.current = { label: label(layout.currentOffset), forMs: now - meta[layout.currentSince] }",
  "  const lastLabel = label(layout.lastOffset)",
  "  if (lastLabel !== '') record.last = { label: lastLabel, agoMs: now - meta[layout.lastLeftAt] }",
  "  const phaseLabel = label(layout.phaseOffset)",
  "  if (phaseLabel !== '') record.phase = { label: phaseLabel, forMs: now - meta[layout.phaseSince] }",
  "  const pending = meta[layout.pendingWrites]",
  "  const oldest = meta[layout.oldestPendingAt]",
  "  record.pendingWrites = pending",
  "  if (pending > 0 && oldest > 0) record.oldestPendingMs = now - oldest",
  "  record.wakeups = wakeups",
  "  return record",
  "}",
  "let reported = 0",
  "let wakeups = 0",
  "let lastWake = 0",
  "let worstSilentMs = 0",
  "let backlogReported = false",
  "let wokeAt = 0",
  "let wedged = false",
  "setInterval(function () {",
  "  const now = Date.now()",
  "  const silentMs = now - meta[layout.tick]",
  "  if (silentMs >= data.wakeMs && now - lastWake >= data.wakeMs) {",
  "    lastWake = now",
  "    wakeups++",
  "    if (wokeAt === 0) wokeAt = now",
  '    try { parentPort.postMessage("wake") } catch {}',
  "  }",
  "  if (wokeAt > 0 && !wedged) {",
  "    const worked = meta[layout.workAt] > wokeAt || meta[layout.currentActive] === 1",
  "    if (worked || meta[layout.waiting] === 1) wokeAt = 0",
  "    else if (now - wokeAt >= data.wedgedMs) {",
  "      wedged = true",
  '      append(describe("wedged", now, now - wokeAt))',
  '      try { parentPort.postMessage("wedged") } catch {}',
  "    }",
  "  }",
  "  if (reported < data.reportMs.length && silentMs >= data.reportMs[reported]) {",
  '    append(describe("stall", now, silentMs))',
  "    reported++",
  "  }",
  "  worstSilentMs = Math.max(worstSilentMs, silentMs)",
  "  if (silentMs < 1000) {",
  '    if (reported > 0 || wakeups > 0) append(describe("recovered", now, worstSilentMs))',
  "    reported = 0",
  "    worstSilentMs = 0",
  "    wakeups = 0",
  "  }",
  "  const pending = meta[layout.pendingWrites]",
  "  const oldest = meta[layout.oldestPendingAt]",
  "  const backlogged = pending > 0 && oldest > 0 && now - oldest >= data.backlogMs",
  '  if (backlogged && !backlogReported) append(describe("write-backlog", now))',
  "  backlogReported = backlogged",
  "}, 500)",
].join("\n")

export const start = (input: Input): (() => void) => {
  const shared = new SharedArrayBuffer(StallLabel.BUFFER_BYTES)
  StallLabel.install(shared)
  const ticker = setInterval(StallLabel.tick, input.tickMs ?? TICK_MS)
  ticker.unref?.()
  let worker: Worker | undefined
  try {
    worker = new Worker(THREAD_SOURCE, {
      eval: true,
      workerData: {
        shared,
        file: input.file,
        pid: process.pid,
        sessionID: input.sessionID,
        attemptID: input.attemptID,
        reportMs: [...STALL_REPORT_MS],
        backlogMs: WRITE_BACKLOG_MS,
        wakeMs: WAKE_MS,
        wedgedMs: input.wedgedAfterWakeMs ?? WEDGED_AFTER_WAKE_MS,
        layout: StallLabel.LAYOUT,
      },
    })
    worker.on("error", () => undefined)
    worker.on("message", (message) => {
      StallLabel.tick()
      if (message === "wedged") input.onWedged?.()
    })
    worker.unref()
  } catch {
    worker = undefined
  }
  return () => {
    clearInterval(ticker)
    void worker?.terminate().catch(() => undefined)
  }
}

export const recordsFor = (text: string, pid: number): readonly Record[] =>
  text
    .split("\n")
    .flatMap((line) => {
      if (!line.trim()) return []
      try {
        const record = JSON.parse(line) as Record
        return record.pid === pid ? [record] : []
      } catch {
        return []
      }
    })
