import type { Writable } from "node:stream"
import { spillLarge } from "./protocol-framing"
import { StallLabel } from "@novaclaw/core/util/stall-label"

export type ProtocolWritable = Pick<Writable, "write" | "on">

export const LARGE_MESSAGE_BYTES = 256 * 1024

export const SLOW_FLUSH_MS = 1_000

export const SENDING_REPORT_BYTES = 64 * 1024

export function observeErrors(stream: ProtocolWritable, fail: (error: Error) => void) {
  stream.on("error", fail)
}

const inFlight = new WeakMap<ProtocolWritable, Promise<void>>()

export function write(stream: ProtocolWritable, line: string, fail: (error: Error) => void): Promise<void> {
  const previous = inFlight.get(stream) ?? Promise.resolve()
  const next = previous
    .then(() => submit(stream, line, fail))
    .catch((error) => fail(error instanceof Error ? error : new Error(String(error))))
  inFlight.set(stream, next)
  return next
}

async function submit(stream: ProtocolWritable, line: string, fail: (error: Error) => void): Promise<void> {
  const startedAt = Date.now()
  const large = line.length >= LARGE_MESSAGE_BYTES
  const payload = await spillLarge(line)
  if (process.env.NOVACLAW_BEAT_PROBE !== "0" && line.length >= SENDING_REPORT_BYTES)
    process.stderr.write(`[proto] sending logical=${line.length} wire=${payload.length} pid=${process.pid}\n`)
  const settle = StallLabel.writeQueued()
  try {
    StallLabel.enter(`protocol write ${payload.length}B`)
    stream.write(payload, (error?: Error | null) => {
      settle()
      const flushedMs = Date.now() - startedAt
      if (flushedMs >= SLOW_FLUSH_MS || large)
        process.stderr.write(
          `[proto] send bytes=${line.length} sent=${payload.length} flushed=${flushedMs}ms pid=${process.pid}\n`,
        )
      if (error) fail(error)
    })
  } catch (error) {
    settle()
    fail(error instanceof Error ? error : new Error(String(error)))
  } finally {
    StallLabel.leave()
  }
}
