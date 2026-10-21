export * as ReapRecord from "./reap-record"

import fs from "node:fs/promises"
import path from "node:path"
import type { ProcessProbe } from "./process-probe"

export const TAIL_LINES = 30
export const LINE_CHARS = 400
export const ROTATE_BYTES = 1024 * 1024

const MARKS = ["[stage]", "[proto]", "[lock]", "[sql]", "[beat-probe]"] as const

export type Mark = (typeof MARKS)[number]

export interface Tail {
  readonly push: (chunk: string) => void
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
      if (partial.length > LINE_CHARS * 4) {
        keep(partial)
        partial = ""
      }
      for (const line of parts) keep(line)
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
}

export const append = async (file: string, entry: Entry): Promise<string | undefined> => {
  try {
    await fs.mkdir(path.dirname(file), { recursive: true })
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
  (file === undefined
    ? "No reap record file is configured."
    : failure === undefined
      ? `Its last ${entry.tail.length} stderr lines are in ${file}.`
      : `The reap record could not be written to ${file}: ${failure}.`)
