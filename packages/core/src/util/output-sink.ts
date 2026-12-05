export * as OutputSink from "./output-sink"

import { Directory } from "./directory"
import fs from "node:fs"
import path from "node:path"

export const DEFAULT_QUEUE_BYTES = 1024 * 1024
export const DEFAULT_ROTATE_BYTES = 10 * 1024 * 1024

export interface Sink {
  readonly write: (chunk: string | Uint8Array) => void
  readonly stats: () => { readonly writtenBytes: number; readonly droppedBytes: number; readonly broken: boolean }
  readonly flushed: (timeoutMs: number) => Promise<boolean>
}

export type Deliver = (chunk: Buffer, done: (error?: Error | null) => void) => void

const make = (
  deliver: Deliver,
  queueBytes: number,
  onError: "stop" | "skip",
  describeDrop: (bytes: number) => string,
): Sink => {
  const pending: Buffer[] = []
  let queued = 0
  let inFlight = false
  let broken = false
  let writtenBytes = 0
  let droppedBytes = 0
  let unreportedDrop = 0
  let idleWaiters: Array<() => void> = []
  const pump = () => {
    if (!inFlight && (broken || pending.length === 0)) {
      const waiting = idleWaiters
      idleWaiters = []
      for (const resolve of waiting) resolve()
    }
    if (inFlight || broken || pending.length === 0) return
    const chunk = Buffer.concat(pending.splice(0))
    queued = 0
    inFlight = true
    deliver(chunk, (error) => {
      inFlight = false
      if (error) {
        droppedBytes += chunk.length
        if (onError === "stop") {
          broken = true
          pump()
          return
        }
        unreportedDrop += chunk.length
        pump()
        return
      }
      writtenBytes += chunk.length
      pump()
    })
  }
  return {
    write: (input) => {
      const chunk = typeof input === "string" ? Buffer.from(input) : Buffer.from(input)
      if (broken || queued + chunk.length > queueBytes) {
        droppedBytes += chunk.length
        unreportedDrop += chunk.length
        return
      }
      if (unreportedDrop > 0) {
        const note = Buffer.from(describeDrop(unreportedDrop))
        unreportedDrop = 0
        pending.push(note)
        queued += note.length
      }
      pending.push(chunk)
      queued += chunk.length
      pump()
    },
    stats: () => ({ writtenBytes, droppedBytes, broken }),
    flushed: (timeoutMs) =>
      new Promise<boolean>((resolve) => {
        if (!inFlight && (broken || pending.length === 0)) return resolve(true)
        const timer = setTimeout(() => resolve(false), timeoutMs)
        idleWaiters.push(() => {
          clearTimeout(timer)
          resolve(true)
        })
      }),
  }
}

const unreadDrop = (bytes: number) => `[output] ${bytes} bytes were dropped here while nothing was reading this stream\n`

export const withDelivery = (deliver: Deliver, options: { readonly queueBytes?: number } = {}): Sink =>
  make(deliver, options.queueBytes ?? DEFAULT_QUEUE_BYTES, "stop", unreadDrop)

export const toDescriptor = (fd: number, queueBytes = DEFAULT_QUEUE_BYTES): Sink =>
  withDelivery((chunk, done) => fs.write(fd, chunk, (error) => done(error)), { queueBytes })

export const toFile = (
  file: string,
  options: { readonly queueBytes?: number; readonly rotateBytes?: number } = {},
): Sink => {
  const rotateBytes = options.rotateBytes ?? DEFAULT_ROTATE_BYTES
  let size: number | undefined
  const deliver: Deliver = (chunk, done) => {
    const append = (retry = true): void =>
      fs.appendFile(file, chunk, (error) => {
        if (error?.code === "ENOENT" && retry) {
          Directory.ensure(path.dirname(file)).then(
            () => append(false),
            () => append(false),
          )
          return
        }
        if (!error) size = (size ?? 0) + chunk.length
        done(error)
      })
    const sized = (current: number) => {
      size = current
      if (current + chunk.length <= rotateBytes) return append()
      fs.rename(file, `${file}.1`, (error) => {
        if (error && error.code !== "ENOENT") return done(error)
        size = 0
        append()
      })
    }
    if (size !== undefined) return sized(size)
    fs.stat(file, (error, stat) => sized(error ? 0 : stat.size))
  }
  return make(deliver, options.queueBytes ?? DEFAULT_QUEUE_BYTES, "skip", (bytes) =>
    `[output] ${bytes} bytes were dropped here because the disk did not keep up\n`,
  )
}
