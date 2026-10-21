import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"

import { readBounded, readBoundedText } from "./bounded-stream"

const chunks = (...sizes: number[]) => Stream.fromIterable(sizes.map((n) => new Uint8Array(n).fill(65)))

describe("readBounded", () => {
  test("keeps at most maxBytes and says it truncated", async () => {
    const read = await Effect.runPromise(readBounded(chunks(10, 10, 10), 15))
    expect(read.bytes.length).toBe(15)
    expect(read.truncated).toBe(true)
  })

  test("🔴 STOPS reading — it does not drain the rest of the stream", async () => {
    let pulled = 0
    const counted = Stream.fromIterable([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).pipe(
      Stream.rechunk(1),
      Stream.map((i) => {
        pulled = i
        return new Uint8Array(10).fill(65)
      }),
    )
    const read = await Effect.runPromise(readBounded(counted, 15))
    expect(read.truncated).toBe(true)
    expect(pulled).toBe(2)
  })

  test("a stream under the bound comes back whole and untruncated", async () => {
    const read = await Effect.runPromise(readBounded(chunks(4, 4), 100))
    expect(read.bytes.length).toBe(8)
    expect(read.truncated).toBe(false)
  })

  test("🔴 a body delivered in ONE chunk exactly the size of the cap still reports truncation", async () => {
    const read = await Effect.runPromise(readBounded(chunks(16_384, 3_616), 16_384))
    expect(read.bytes.length).toBe(16_384)
    expect(read.truncated).toBe(true)
  })

  test("a body exactly AT the cap with nothing after it is not truncated", async () => {
    const read = await Effect.runPromise(readBounded(chunks(16_384), 16_384))
    expect(read.bytes.length).toBe(16_384)
    expect(read.truncated).toBe(false)
  })

  test("an empty stream is not a truncation", async () => {
    const read = await Effect.runPromise(readBounded(Stream.empty, 100))
    expect(read.bytes.length).toBe(0)
    expect(read.truncated).toBe(false)
  })

  test("readBoundedText decodes what it kept", async () => {
    const read = await Effect.runPromise(readBoundedText(chunks(3, 3), 4))
    expect(read.text).toBe("AAAA")
    expect(read.truncated).toBe(true)
  })
})
