import { OutputSink } from "@novaclaw/core/util/output-sink"

type GuardedStream = {
  readonly isTTY?: boolean
  readonly fd?: number
  write: (...args: never[]) => boolean
}

export function guardStdio(
  streams: readonly GuardedStream[] = [process.stdout, process.stderr],
  sinkFor: (fd: number) => OutputSink.Sink = (fd) => OutputSink.toDescriptor(fd),
): number {
  let guarded = 0
  for (const stream of streams) {
    if (stream.isTTY === true || typeof stream.fd !== "number") continue
    const sink = sinkFor(stream.fd)
    stream.write = ((chunk: string | Uint8Array, encoding?: unknown, callback?: unknown) => {
      const done = typeof encoding === "function" ? encoding : callback
      sink.write(typeof chunk === "string" && typeof encoding === "string" ? Buffer.from(chunk, encoding as BufferEncoding) : chunk)
      if (typeof done === "function") queueMicrotask(() => (done as () => void)())
      return true
    }) as GuardedStream["write"]
    guarded++
  }
  return guarded
}
