import { Effect, Stream } from "effect"

export type BoundedRead = {
  readonly bytes: Uint8Array
  readonly truncated: boolean
}

export const readBounded = <E, R>(
  stream: Stream.Stream<Uint8Array, E, R>,
  maxBytes: number,
): Effect.Effect<BoundedRead, E, R> =>
  Effect.suspend(() => {
    let seen = 0
    return Stream.runFold(
      stream.pipe(
        Stream.takeUntil((chunk: Uint8Array) => {
          seen += chunk.length
          return seen > maxBytes
        }),
      ),
      () => ({ chunks: [] as Uint8Array[], bytes: 0 }),
      (acc, chunk) => {
        const remaining = maxBytes - acc.bytes
        if (remaining > 0) acc.chunks.push(remaining >= chunk.length ? chunk : chunk.slice(0, remaining))
        acc.bytes += chunk.length
        return acc
      },
    ).pipe(
      Effect.map((acc) => {
        const total = acc.chunks.reduce((n, c) => n + c.length, 0)
        const bytes = new Uint8Array(total)
        let at = 0
        for (const chunk of acc.chunks) {
          bytes.set(chunk, at)
          at += chunk.length
        }
        return { bytes, truncated: acc.bytes > maxBytes }
      }),
    )
  })

export const readBoundedText = <E, R>(
  stream: Stream.Stream<Uint8Array, E, R>,
  maxBytes: number,
): Effect.Effect<{ readonly text: string; readonly truncated: boolean }, E, R> =>
  readBounded(stream, maxBytes).pipe(
    Effect.map((read) => ({ text: new TextDecoder().decode(read.bytes), truncated: read.truncated })),
  )
