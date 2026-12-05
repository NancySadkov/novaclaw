export * as ServeOutput from "./serve-output"

import { OutputSink } from "@novaclaw/core/util/output-sink"

export const FLUSH_MS = 2_000

export interface Sinks {
  readonly out: OutputSink.Sink
  readonly err: OutputSink.Sink
  readonly log: OutputSink.Sink
}

export interface Output {
  readonly say: (line: string) => void
  readonly warn: (line: string) => void
  readonly record: (line: string) => void
  readonly forward: (
    stream: ReadableStream<Uint8Array>,
    to: "out" | "err",
    onLine: (line: string) => void,
  ) => Promise<void>
  readonly flush: () => Promise<void>
}

const stamped = (line: string) => `${new Date().toISOString()} ${line}\n`

export const make = (sinks: () => Sinks): Output => {
  const forward: Output["forward"] = async (stream, to, onLine) => {
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    let pending = ""
    const line = (text: string) => {
      sinks().log.write(stamped(text))
      onLine(text)
    }
    for (;;) {
      const item = await reader.read()
      if (item.done) break
      sinks()[to].write(item.value)
      pending += decoder.decode(item.value, { stream: true })
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() ?? ""
      for (const each of lines) line(each)
    }
    pending += decoder.decode()
    if (pending) line(pending)
  }
  return {
    say: (text) => {
      sinks().out.write(`${text}\n`)
      sinks().log.write(stamped(text))
    },
    warn: (text) => {
      sinks().err.write(`${text}\n`)
      sinks().log.write(stamped(text))
    },
    record: (text) => {
      sinks().log.write(stamped(text))
    },
    forward,
    flush: async () => {
      const current = sinks()
      await Promise.all([current.out, current.err, current.log].map((sink) => sink.flushed(FLUSH_MS)))
    },
  }
}

export const toParentAndFile = (file: () => string): (() => Sinks) => {
  let made: Sinks | undefined
  return () =>
    (made ??= { out: OutputSink.toDescriptor(1), err: OutputSink.toDescriptor(2), log: OutputSink.toFile(file()) })
}
