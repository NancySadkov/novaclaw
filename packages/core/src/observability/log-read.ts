export * as LogRead from "./log-read"

import fs from "node:fs"
import path from "node:path"
import zlib from "node:zlib"
import {
  ATTRIBUTE_CLASSES,
  type AttributeClass,
  type ContentClass,
  EVENTS,
  type EventKey,
  type Level,
  type Subsystem,
} from "@novaclaw/schema/log-events"
import { LogFile } from "./log-file"



export const SCAN_BYTES = 4 * 1024 * 1024
export const MAX_SEGMENT_GZ_BYTES = 32 * 1024 * 1024

export function sources(directory: string, name: string): ReadonlyArray<string> {
  const active = path.join(directory, `${name}.log`)
  const rotated = LogFile.segmentsIn(directory, name)
    .slice()
    .reverse()
    .map((segment) => segment.file)
  return fs.existsSync(active) ? [active, ...rotated] : rotated
}

export function readSegment(file: string, budget: number): string {
  try {
    if (file.endsWith(".gz")) {
      if (fs.statSync(file).size > MAX_SEGMENT_GZ_BYTES) return ""
      return zlib.gunzipSync(fs.readFileSync(file)).toString("utf8")
    }
    const size = fs.statSync(file).size
    if (size <= budget) return fs.readFileSync(file, "utf8")
    const handle = fs.openSync(file, "r")
    try {
      const buffer = Buffer.allocUnsafe(budget)
      fs.readSync(handle, buffer, 0, budget, size - budget)
      const text = buffer.toString("utf8")
      const newline = text.indexOf("\n")
      return newline === -1 ? "" : text.slice(newline + 1)
    } finally {
      fs.closeSync(handle)
    }
  } catch {
    return ""
  }
}


export interface Usage {
  readonly bytes: number
  readonly activeBytes: number
  readonly segments: number
  readonly spanHours?: number
  readonly bytesPerHour?: number
}

export const MIN_RATE_SPAN_MS = 10 * 60 * 1000

export const firstLineTime = LogFile.firstLineTime

export function usage(directory: string, name: string, nowMs: number = Date.now()): Usage {
  const active = path.join(directory, `${name}.log`)
  let activeBytes = 0
  try {
    activeBytes = fs.statSync(active).size
  } catch {
    activeBytes = 0
  }
  const rotated = LogFile.segmentsIn(directory, name)
  const bytes = rotated.reduce((sum, segment) => sum + segment.bytes, 0) + activeBytes
  const since = firstLineTime(active)
  const spanMs = since === undefined ? undefined : nowMs - since
  const usable = spanMs !== undefined && spanMs >= MIN_RATE_SPAN_MS
  return {
    bytes,
    activeBytes,
    segments: rotated.length,
    ...(spanMs === undefined || spanMs < 0 ? {} : { spanHours: round(spanMs / 3_600_000) }),
    ...(usable ? { bytesPerHour: Math.round(activeBytes / (spanMs / 3_600_000)) } : {}),
  }
}

const round = (value: number) => Math.round(value * 100) / 100


export interface Line {
  readonly raw: string
  readonly columns: ReadonlyArray<readonly [string, string]>
  readonly time?: number
  readonly level?: string
  readonly event?: string
}

export function parse(raw: string): Line {
  const columns: Array<readonly [string, string]> = []
  let index = 0
  while (index < raw.length) {
    while (index < raw.length && raw[index] === " ") index += 1
    const equals = raw.indexOf("=", index)
    if (equals === -1) break
    const key = raw.slice(index, equals)
    if (key.length === 0 || key.includes(" ")) break
    index = equals + 1
    let value: string
    if (raw[index] === '"') {
      let cursor = index + 1
      while (cursor < raw.length) {
        if (raw[cursor] === "\\") cursor += 2
        else if (raw[cursor] === '"') break
        else cursor += 1
      }
      const literal = raw.slice(index, Math.min(cursor + 1, raw.length))
      try {
        value = JSON.parse(literal) as string
      } catch {
        value = literal
      }
      index = cursor + 1
    } else {
      let cursor = raw.indexOf(" ", index)
      if (cursor === -1) cursor = raw.length
      value = raw.slice(index, cursor)
      index = cursor
    }
    columns.push([key, value] as const)
  }
  const first = (name: string) => columns.find(([key]) => key === name)?.[1]
  const timestamp = first("timestamp")
  const time = timestamp === undefined ? undefined : Date.parse(timestamp)
  return {
    raw,
    columns,
    time: time === undefined || Number.isNaN(time) ? undefined : time,
    level: first("level"),
    event: first("event"),
  }
}


export const LEVEL_ORDER: Readonly<Record<Level, number>> = { debug: 0, info: 1, warn: 2, error: 3 }
const LEVEL_OF_COLUMN: Readonly<Record<string, Level>> = {
  DEBUG: "debug",
  INFO: "info",
  WARN: "warn",
  ERROR: "error",
  FATAL: "error",
}

export interface Filter {
  readonly level?: Level
  readonly key?: string
  readonly subsystem?: Subsystem
  readonly correlator?: string
  readonly match?: string
  readonly sinceMs?: number
}

export function matches(line: Line, filter: Filter): boolean {
  if (filter.level !== undefined) {
    const level = line.level === undefined ? undefined : LEVEL_OF_COLUMN[line.level]
    if (level !== undefined && LEVEL_ORDER[level] < LEVEL_ORDER[filter.level]) return false
    if (level === undefined && filter.level !== "debug") return false
  }
  if (filter.key !== undefined && line.event !== filter.key && !(line.event ?? "").startsWith(filter.key))
    return false
  if (filter.subsystem !== undefined && !(line.event ?? "").startsWith(`${filter.subsystem}.`)) return false
  if (filter.sinceMs !== undefined && (line.time === undefined || line.time < filter.sinceMs)) return false
  if (filter.correlator !== undefined && !line.columns.some(([, value]) => value === filter.correlator)) return false
  if (filter.match !== undefined && !line.raw.toLowerCase().includes(filter.match.toLowerCase())) return false
  return true
}


export type Plane = "local" | "maintenance"

const LINE_COLUMNS: Readonly<Record<string, ContentClass>> = {
  timestamp: "none",
  level: "none",
  run: "none",
  event: "none",
  message: "none",
}

export function classOf(line: Line, column: string): ContentClass | undefined {
  const key = line.event
  if (key === undefined || !(key in EVENTS)) return undefined
  if (column in LINE_COLUMNS) return LINE_COLUMNS[column]
  const attributes = EVENTS[key as EventKey].attributes as Readonly<Record<string, AttributeClass>>
  const cls = attributes[column]
  return cls === undefined ? undefined : ATTRIBUTE_CLASSES[cls].content
}

export const withheld = (cls: ContentClass | undefined) => `‹${cls ?? "unclassified"}›`

export function project(line: Line, plane: Plane): string {
  if (plane === "local") return line.raw
  return line.columns
    .map(([key, value]) => {
      const cls = classOf(line, key)
      return `${key}=${cls === "none" ? quote(value) : withheld(cls)}`
    })
    .join(" ")
}

const quote = (value: string) => (/^[^\s="\\]+$/.test(value) ? value : JSON.stringify(value))


export const SPEAKS_FOR_OTHERS: Readonly<Record<AttributeClass, boolean>> = {
  id: false,
  count: false,
  flag: false,
  correlate: false,
  path: false,
  text: true,
  fault: true,
  list: true,
}

export const speaksForOthers = (cls: AttributeClass): boolean => SPEAKS_FOR_OTHERS[cls]

export function carriesForeign(line: Line, plane: Plane): boolean {
  const key = line.event
  const attributes =
    key === undefined || !(key in EVENTS)
      ? undefined
      : (EVENTS[key as EventKey].attributes as Readonly<Record<string, AttributeClass>>)
  return line.columns.some(([column]) => {
    const cls = classOf(line, column)
    if (plane === "maintenance" && cls !== "none") return false
    if (cls === undefined) return true
    const declared = attributes?.[column]
    return declared !== undefined && speaksForOthers(declared)
  })
}


export interface Query extends Filter {
  readonly directory: string
  readonly name: string
  readonly limit: number
  readonly plane?: Plane
  readonly scanBytes?: number
}

export interface Result {
  readonly lines: ReadonlyArray<Line>
  readonly scanned: number
  readonly truncated: boolean
  readonly segments: ReadonlyArray<string>
}

export function scan(query: Query): Result {
  const budget = query.scanBytes ?? SCAN_BYTES
  const collected: Line[] = []
  const opened: string[] = []
  let scanned = 0
  let spent = 0
  let truncated = false
  for (const file of sources(query.directory, query.name)) {
    if (spent >= budget) {
      truncated = true
      break
    }
    const text = readSegment(file, budget - spent)
    spent += Buffer.byteLength(text)
    opened.push(file)
    const raws = text.split("\n")
    for (let index = raws.length - 1; index >= 0; index -= 1) {
      const raw = raws[index]!.trimEnd()
      if (raw.length === 0) continue
      scanned += 1
      const line = parse(raw)
      if (!matches(line, query)) continue
      collected.push(line)
      if (collected.length >= query.limit) break
    }
    if (collected.length >= query.limit) break
  }
  return { lines: collected.reverse(), scanned, truncated, segments: opened }
}

export function tally(query: Query, by: "event" | "level" | "subsystem"): ReadonlyArray<readonly [string, number]> {
  const totals = new Map<string, number>()
  const budget = query.scanBytes ?? SCAN_BYTES
  let spent = 0
  for (const file of sources(query.directory, query.name)) {
    if (spent >= budget) break
    const text = readSegment(file, budget - spent)
    spent += Buffer.byteLength(text)
    for (const raw of text.split("\n")) {
      if (raw.trim().length === 0) continue
      const line = parse(raw.trimEnd())
      if (!matches(line, query)) continue
      const event = line.event ?? "(unkeyed)"
      const bucket =
        by === "level"
          ? (line.level ?? "(none)")
          : by === "subsystem"
            ? event === "(unkeyed)"
              ? "(unkeyed)"
              : (event.split(".")[0] ?? "(unkeyed)")
            : event
      totals.set(bucket, (totals.get(bucket) ?? 0) + 1)
    }
  }
  return [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}
