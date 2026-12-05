export * as LogFile from "./log-file"

import { Directory } from "../util/directory"
import fsSync from "node:fs"
import path from "node:path"
import zlib from "node:zlib"
import { displayPath } from "../util/path"


export const SEGMENT_BYTES = 8 * 1024 * 1024
export { TOTAL_BYTES, MAX_AGE_MS } from "./log-bounds"
import { MAX_AGE_MS, TOTAL_BYTES } from "./log-bounds"
import { LogSettings } from "./log-settings"
import { escapeRegExp } from "@novaclaw/schema/text"
export const FLUSH_MS = 1000
export const BUFFER_BYTES = 64 * 1024

export const APPEND_RETRY_LIMIT = 5
export const ROTATION_STUCK_MULTIPLE = 2
export const TMP_GRACE_MS = 5 * 60 * 1000

export const stampOf = (date: Date): string =>
  date.toISOString().replaceAll("-", "").replaceAll(":", "").replace(".", "")

const STAMP = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/

export function timeOfStamp(stamp: string): number | undefined {
  const parts = STAMP.exec(stamp)
  if (!parts) return undefined
  const [, year, month, day, hour, minute, second, millis] = parts as unknown as string[]
  return Date.UTC(+year!, +month! - 1, +day!, +hour!, +minute!, +second!, +millis!)
}

export interface Segment {
  readonly file: string
  readonly stamp: string
  readonly time: number
  readonly compressed: boolean
  readonly bytes: number
}

const sizeOf = (file: string): number => {
  try {
    return fsSync.statSync(file).size
  } catch {
    return 0
  }
}

export function segmentsIn(directory: string, name: string): Segment[] {
  const pattern = new RegExp(`^${escapeRegExp(name)}-(\\d{8}T\\d{9}Z)\\.log(\\.gz)?$`)
  let entries: string[]
  try {
    entries = fsSync.readdirSync(directory)
  } catch {
    return []
  }
  const segments: Segment[] = []
  for (const entry of entries) {
    const match = pattern.exec(entry)
    if (!match) continue
    const time = timeOfStamp(match[1]!)
    if (time === undefined) continue
    const file = path.join(directory, entry)
    segments.push({ file, stamp: match[1]!, time, compressed: match[2] !== undefined, bytes: sizeOf(file) })
  }
  return segments.sort((a, b) => a.stamp.localeCompare(b.stamp))
}

export interface Residue {
  readonly file: string
  readonly time: number
  readonly bytes: number
}

export function residueIn(directory: string, name: string): Residue[] {
  const segment = new RegExp(`^${escapeRegExp(name)}-\\d{8}T\\d{9}Z\\.log(\\.gz)?$`)
  const active = `${name}.log`
  let entries: string[]
  try {
    entries = fsSync.readdirSync(directory)
  } catch {
    return []
  }
  const residue: Residue[] = []
  for (const entry of entries) {
    if (entry === active || segment.test(entry)) continue
    const file = path.join(directory, entry)
    try {
      const stat = fsSync.statSync(file)
      if (!stat.isFile()) continue
      residue.push({ file, time: stat.mtimeMs, bytes: stat.size })
    } catch {
      continue
    }
  }
  return residue.sort((a, b) => a.time - b.time)
}

export function firstLineTime(file: string): number | undefined {
  try {
    const size = fsSync.statSync(file).size
    if (size === 0) return undefined
    const handle = fsSync.openSync(file, "r")
    try {
      const want = Math.min(size, 8192)
      const buffer = Buffer.allocUnsafe(want)
      fsSync.readSync(handle, buffer, 0, want, 0)
      const text = buffer.toString("utf8")
      const newline = text.indexOf("\n")
      if (newline === -1 && size > want) return undefined
      const line = newline === -1 ? text : text.slice(0, newline)
      const stamp = /(?:^|\s)timestamp=("[^"]*"|\S+)/.exec(line)?.[1]
      if (stamp === undefined) return undefined
      const parsed = Date.parse(stamp.startsWith('"') ? stamp.slice(1, -1) : stamp)
      return Number.isNaN(parsed) ? undefined : parsed
    } finally {
      fsSync.closeSync(handle)
    }
  } catch {
    return undefined
  }
}

export type State = { readonly kind: "ok" } | { readonly kind: "unavailable"; readonly reason: string }

export interface Options {
  readonly file: string
  readonly segmentBytes?: number
  readonly totalBytes?: number
  readonly maxAgeMs?: number | (() => number)
  readonly flushMs?: number
  readonly now?: () => Date
  readonly compress?: (input: Buffer) => Buffer | Promise<Buffer>
  readonly appendFn?: (fd: number, chunk: Buffer) => void
  readonly appendAsyncFn?: (fd: number, chunk: Buffer) => Promise<number>
  readonly renameFn?: (from: string, to: string) => void
  readonly truncateFn?: (file: string) => void
  readonly onDegrade?: (reason: string, file: string) => void
  readonly mirrored?: boolean
}

const gzip = (input: Buffer): Promise<Buffer> =>
  new Promise((resolve, reject) =>
    zlib.gzip(input, { level: 6 }, (error, output) => (error ? reject(error) : resolve(output))),
  )

const live = new Set<Writer>()
let hooked = false
function hookExit() {
  if (hooked) return
  hooked = true
  process.on("exit", () => {
    for (const writer of live) writer.flush()
  })
}

export class Writer {
  readonly file: string
  readonly directory: string
  readonly name: string

  private readonly options: Options
  private readonly segmentBytes: number
  private readonly totalBytes: number
  private readonly maxAgeMs: () => number
  private readonly flushMs: number
  private readonly now: () => Date

  private fd: number | undefined
  private size = 0
  private inflight: string | undefined
  private activeSince: number | undefined
  private buffer: string[] = []
  private buffered = 0
  private appendFailures = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private work: Promise<void> = Promise.resolve()

  state: State = { kind: "ok" }
  dropped = 0
  rotations = 0
  rotationsBlocked = 0
  truncations = 0
  rotationsByAge = 0

  constructor(options: Options) {
    this.options = options
    this.file = options.file
    this.directory = path.dirname(options.file)
    this.name = path.basename(options.file).replace(/\.log$/, "")
    this.segmentBytes = options.segmentBytes ?? SEGMENT_BYTES
    this.totalBytes = options.totalBytes ?? TOTAL_BYTES
    const configuredMaxAge = options.maxAgeMs
    this.maxAgeMs =
      typeof configuredMaxAge === "function" ? configuredMaxAge : () => configuredMaxAge ?? LogSettings.maxAgeMs()
    this.flushMs = options.flushMs ?? FLUSH_MS
    this.now = options.now ?? (() => new Date())
    this.open()
    if (this.state.kind === "ok") {
      live.add(this)
      hookExit()
      if (this.tooOld()) this.rotate()
      this.sweep()
    }
  }

  get available(): boolean {
    return this.state.kind === "ok"
  }

  private open(): void {
    try {
      Directory.ensureSync(this.directory)
      this.fd = fsSync.openSync(this.file, "a")
      this.size = sizeOf(this.file)
      this.activeSince = firstLineTime(this.file)
    } catch (cause) {
      this.degrade(cause instanceof Error ? cause.message : String(cause))
    }
  }

  private tooOld(): boolean {
    return this.activeSince !== undefined && this.now().getTime() - this.activeSince >= this.maxAgeMs()
  }

  private degrade(reason: string): void {
    if (this.state.kind === "unavailable") return
    this.state = { kind: "unavailable", reason }
    this.closeFd()
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    live.delete(this)
    const pending = this.buffer.join("")
    this.buffer = []
    this.buffered = 0
    if (pending && !this.options.mirrored) process.stderr.write(pending)
    this.options.onDegrade?.(reason, this.file)
  }

  private closeFd(): void {
    if (this.fd === undefined) return
    try {
      fsSync.closeSync(this.fd)
    } catch {
      // Nothing useful to do with a failing close; the handle is going away with the process.
    }
    this.fd = undefined
  }

  write(line: string, immediate = false): boolean {
    if (this.state.kind === "unavailable") {
      this.dropped++
      return false
    }
    this.buffer.push(line)
    this.buffered += Buffer.byteLength(line, "utf8")
    if (immediate) {
      this.flush()
      return this.available
    }
    if (this.buffered >= BUFFER_BYTES) {
      this.flush(false)
      return this.available
    }
    if (this.timer === undefined) {
      this.timer = setTimeout(() => {
        this.timer = undefined
        this.flush(false)
      }, this.flushMs)
      this.timer.unref?.()
    }
    return true
  }

  flush(sync = true): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    const head = this.inflight
    if (this.buffer.length === 0 && head === undefined) return
    if (this.fd === undefined) {
      this.degrade("the log file handle was lost")
      return
    }
    if (!sync && head !== undefined) return
    const text = `${sync ? (head ?? "") : ""}${this.buffer.join("")}`
    if (sync) this.inflight = undefined
    this.buffer = []
    this.buffered = 0
    if (text.length === 0) return
    if (sync) this.appendSync(text)
    else this.appendAsync(text)
  }

  private appendSync(text: string): void {
    const fd = this.fd
    if (fd === undefined) {
      this.degrade("the log file handle was lost")
      return
    }
    const chunk = Buffer.from(text, "utf8")
    try {
      const append = this.options.appendFn ?? defaultAppend
      append(fd, chunk)
      this.size += chunk.length
      this.activeSince ??= this.now().getTime()
      this.appendFailures = 0
    } catch (cause) {
      this.buffer = [text, ...this.buffer]
      this.buffered += chunk.length
      this.appendFailures += 1
      if (this.appendFailures >= APPEND_RETRY_LIMIT)
        this.degrade(cause instanceof Error ? cause.message : String(cause))
      return
    }
    if (this.size >= this.segmentBytes || this.tooOld()) this.rotate()
  }

  private appendAsync(text: string): void {
    const fd = this.fd
    if (fd === undefined) {
      this.degrade("the log file handle was lost")
      return
    }
    this.inflight = text
    const append = this.options.appendAsyncFn ?? defaultAppendAsync
    void append(fd, Buffer.from(text, "utf8")).then(
      (written) => {
        if (this.inflight === text) this.inflight = undefined
        this.size += written
        this.activeSince ??= this.now().getTime()
        this.appendFailures = 0
        if (this.size >= this.segmentBytes || this.tooOld()) this.rotate()
      },
      (cause) => {
        if (this.inflight === text) this.inflight = undefined
        this.buffer = [text, ...this.buffer]
        this.buffered += Buffer.byteLength(text, "utf8")
        this.appendFailures += 1
        if (this.appendFailures >= APPEND_RETRY_LIMIT)
          this.degrade(cause instanceof Error ? cause.message : String(cause))
      },
    )
  }

  rotate(): void {
    if (this.state.kind === "unavailable") return
    const byAge = this.tooOld()
    this.closeFd()
    const target = this.freeTarget()
    let renamed = true
    try {
      const rename = this.options.renameFn ?? fsSync.renameSync
      rename(this.file, target)
    } catch {
      renamed = false
      this.rotationsBlocked++
    }
    this.open()
    if (!this.available) return
    if (!renamed) {
      if (this.size >= this.segmentBytes * ROTATION_STUCK_MULTIPLE) {
        this.closeFd()
        let truncated = false
        try {
          const truncate = this.options.truncateFn ?? ((file: string) => fsSync.truncateSync(file, 0))
          truncate(this.file)
          truncated = true
        } catch {
          // Even truncation refused. Nothing here is worth crashing the instance over.
        }
        this.open()
        if (!this.available) return
        if (truncated) {
          this.size = 0
          this.truncations++
          process.stderr.write(
            `[novaclaw] WARNING: ${displayPath(this.file)} could not be rotated (something else is holding it ` +
              `open) and passed its hard cap, so it was truncated. Earlier lines from this run are gone.\n`,
          )
        }
      }
      return
    }
    this.rotations++
    if (byAge) this.rotationsByAge++
    this.work = this.work.then(() => this.compressAndSweep(target)).catch(() => {})
  }

  private freeTarget(): string {
    let time = this.now().getTime()
    for (let attempt = 0; attempt < 1000; attempt++) {
      const target = path.join(this.directory, `${this.name}-${stampOf(new Date(time))}.log`)
      if (!fsSync.existsSync(target) && !fsSync.existsSync(`${target}.gz`)) return target
      time++
    }
    return path.join(this.directory, `${this.name}-${stampOf(new Date(time))}.log`)
  }

  private async compressAndSweep(segment: string): Promise<void> {
    await this.compressSegment(segment)
    this.sweep()
  }

  private async compressSegment(segment: string): Promise<void> {
    const compress = this.options.compress ?? gzip
    const temporary = `${segment}.gz.tmp`
    try {
      const output = await compress(fsSync.readFileSync(segment))
      fsSync.writeFileSync(temporary, output)
      fsSync.renameSync(temporary, `${segment}.gz`)
      fsSync.rmSync(segment, { force: true })
    } catch {
      try {
        fsSync.rmSync(temporary, { force: true })
      } catch {
        /* swept by `sweep()` on its grace period */
      }
    }
  }

  sweep(): number {
    let freed = 0
    try {
      const cutoff = this.now().getTime() - this.maxAgeMs()
      const segments = segmentsIn(this.directory, this.name)
      const residue = residueIn(this.directory, this.name)
      let total =
        segments.reduce((sum, segment) => sum + segment.bytes, 0) +
        residue.reduce((sum, entry) => sum + entry.bytes, 0) +
        sizeOf(this.file)
      for (const entry of residue) {
        const expired = entry.time < cutoff
        const overBudget = total > this.totalBytes
        if (!expired && !overBudget) break
        if (this.now().getTime() - entry.time < TMP_GRACE_MS) continue
        try {
          fsSync.rmSync(entry.file, { force: true })
        } catch {
          continue
        }
        total -= entry.bytes
        freed += entry.bytes
      }
      for (const segment of segments) {
        const expired = segment.time < cutoff
        const overBudget = total > this.totalBytes
        if (!expired && !overBudget) break
        try {
          fsSync.rmSync(segment.file, { force: true })
        } catch {
          continue
        }
        total -= segment.bytes
        freed += segment.bytes
      }
      for (const entry of fsSync.readdirSync(this.directory)) {
        if (!entry.startsWith(`${this.name}-`) || !entry.endsWith(".gz.tmp")) continue
        const file = path.join(this.directory, entry)
        try {
          if (this.now().getTime() - fsSync.statSync(file).mtimeMs < TMP_GRACE_MS) continue
          const bytes = sizeOf(file)
          fsSync.rmSync(file, { force: true })
          freed += bytes
        } catch {
          continue
        }
      }
    } catch {
      // An unreadable log directory is not a reason to fail whatever triggered the sweep.
    }
    return freed
  }

  close(): void {
    this.flush()
    this.closeFd()
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    live.delete(this)
    if (this.state.kind === "ok") this.state = { kind: "unavailable", reason: "the log file was closed" }
  }

  idle(): Promise<void> {
    return this.work
  }
}

function defaultAppend(fd: number, chunk: Buffer): void {
  let offset = 0
  while (offset < chunk.length) offset += fsSync.writeSync(fd, chunk, offset, chunk.length - offset)
}

async function defaultAppendAsync(fd: number, chunk: Buffer): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    fsSync.write(fd, chunk, 0, chunk.length, null, (error, written) => {
      if (error) reject(error)
      else resolve(written)
    })
  })
}

export const open = (options: Options): Writer => new Writer(options)

export const openWriters = (): number => live.size
