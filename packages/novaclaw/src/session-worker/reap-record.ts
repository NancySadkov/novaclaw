export * as ReapRecord from "./reap-record"

import { Directory } from "@novaclaw/core/util/directory"
import { StallWatch } from "./stall-watch"
import fs from "node:fs/promises"
import path from "node:path"
import type { ProcessProbe } from "./process-probe"

export const TAIL_LINES = 30
export const LINE_CHARS = 400
export const ROTATE_BYTES = 1024 * 1024

const MARKS = ["[stage]", "[proto]", "[lock]", "[sql]", "[beat-probe]"] as const

export type Mark = (typeof MARKS)[number]

export interface Tail {
  readonly push: (chunk: string) => string
  readonly lines: () => readonly string[]
  readonly marks: () => Readonly<Partial<Record<Mark, string>>>
}

export const tail = (): Tail => {
  const kept: string[] = []
  const last: Partial<Record<Mark, string>> = {}
  let partial = ""
  const keep = (line: string) => {
    if (line.trim() === "") return
    const clipped = line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)}…` : line
    kept.push(clipped)
    if (kept.length > TAIL_LINES) kept.shift()
    for (const mark of MARKS) if (line.includes(mark)) last[mark] = clipped
  }
  return {
    push: (chunk) => {
      const parts = (partial + chunk).split(/\r?\n/)
      partial = parts.pop() ?? ""
      const complete = partial.length > LINE_CHARS * 4 ? [...parts, partial] : parts
      if (complete.length > parts.length) partial = ""
      for (const line of complete) keep(line)
      const forwarded = complete.filter((line) => line.trim() !== "" && !MARKS.some((mark) => line.includes(mark)))
      return forwarded.length === 0 ? "" : `${forwarded.join("\n")}\n`
    },
    lines: () => (partial === "" ? [...kept] : [...kept, partial.slice(0, LINE_CHARS)]),
    marks: () => ({ ...last }),
  }
}

export interface Entry {
  readonly at: number
  readonly pid: number
  readonly sessionID: string
  readonly attemptID: string
  readonly generation: number
  readonly outcome: string
  readonly lastHeard: string
  readonly lastHeardAgoMs: number
  readonly silenceMs: number
  readonly stale?: ProcessProbe.Reading
  readonly reaped?: ProcessProbe.Reading
  readonly marks: Readonly<Partial<Record<Mark, string>>>
  readonly tail: readonly string[]
  readonly stalls?: readonly StallWatch.Record[]
}

export const STALL_TAIL_BYTES = 256 * 1024

export const stallsFor = async (file: string, pid: number): Promise<readonly StallWatch.Record[]> => {
  try {
    const handle = await fs.open(file, "r")
    try {
      const size = (await handle.stat()).size
      const length = Math.min(size, STALL_TAIL_BYTES)
      const buffer = Buffer.alloc(length)
      await handle.read(buffer, 0, length, size - length)
      return StallWatch.recordsFor(buffer.toString("utf8"), pid)
    } finally {
      await handle.close()
    }
  } catch {
    return []
  }
}

export const stallSentence = (stalls: readonly StallWatch.Record[] | undefined): string => {
  const wedged = [...(stalls ?? [])].reverse().find((record) => record.kind === "wedged")
  if (wedged !== undefined) {
    const phase = wedged.phase ? ` during ${wedged.phase.label}` : ""
    const detail = [...(stalls ?? [])].reverse().find((record) => record.kind === "wedged-detail")
    const pending = detail?.pendingRPC?.length ? `; it was waiting on ${detail.pendingRPC.join(", ")}` : ""
    const last = `${wedged.last ? `; its last labelled call was "${wedged.last.label}"` : ""}${pending}`
    return (
      `Its watchdog thread woke a parked event loop, but the turn made no progress for ${wedged.silentMs ?? 0} ms` +
      `${phase}${last}, so the worker stopped its heartbeat to be restarted.`
    )
  }
  const worst = [...(stalls ?? [])].reverse().find((record) => record.kind === "stall")
  if (worst === undefined) return "Its watchdog thread recorded no stall."
  const inside = worst.current
    ? `inside "${worst.current.label}" for ${worst.current.forMs} ms`
    : worst.last
      ? `outside any labelled call; the last one was "${worst.last.label}", left ${worst.last.agoMs} ms earlier`
      : "outside any labelled call"
  const phase = worst.phase ? ` during ${worst.phase.label}` : ""
  return `Its watchdog thread saw the main thread stopped ${worst.silentMs ?? 0} ms ${inside}${phase}, with ${worst.pendingWrites ?? 0} protocol writes pending.`
}

export const append = async (file: string, entry: Entry): Promise<string | undefined> => {
  try {
    await Directory.ensure(path.dirname(file))
    const size = (await fs.stat(file).catch(() => undefined))?.size ?? 0
    if (size > ROTATE_BYTES) await fs.rename(file, `${file}.1`)
    await fs.appendFile(file, `${JSON.stringify(entry)}\n`)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export const summary = (entry: Entry, described: string, file: string | undefined, failure: string | undefined) =>
  `Measured from outside the worker ${described}. Last stage mark: ${entry.marks["[stage]"] ?? "none"}. ` +
  `${stallSentence(entry.stalls)} ` +
  (file === undefined
    ? "No reap record file is configured."
    : failure === undefined
      ? `Its last ${entry.tail.length} stderr lines are in ${file}.`
      : `The reap record could not be written to ${file}: ${failure}.`)
