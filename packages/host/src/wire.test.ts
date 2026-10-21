import { describe, expect, test } from "bun:test"
import { decode } from "./wire"

const encode = (records: ReadonlyArray<{ type: number; path: string }>) => {
  const parts: number[] = []
  const encoder = new TextEncoder()
  for (const record of records) {
    parts.push(record.type)
    for (const byte of encoder.encode(record.path)) parts.push(byte)
    parts.push(0)
  }
  return new Uint8Array(parts)
}

describe("wire decode", () => {
  test("reads the four event types with their paths", () => {
    const buffer = encode([
      { type: 1, path: "/a/create.txt" },
      { type: 2, path: "/a/update.txt" },
      { type: 3, path: "/a/delete.txt" },
      { type: 4, path: "" },
    ])
    expect(decode(buffer, buffer.length)).toEqual([
      { type: "create", path: "/a/create.txt" },
      { type: "update", path: "/a/update.txt" },
      { type: "delete", path: "/a/delete.txt" },
      { type: "overflow", path: "" },
    ])
  })

  test("🔴 decodes only `length` bytes, not the whole buffer", () => {
    const buffer = new Uint8Array(256)
    const first = encode([{ type: 1, path: "/only.txt" }])
    buffer.set(first, 0)
    const stale = encode([{ type: 3, path: "/gone.txt" }])
    buffer.set(stale, first.length)
    expect(decode(buffer, first.length)).toEqual([{ type: "create", path: "/only.txt" }])
  })

  test("non-ASCII paths survive the round trip", () => {
    const buffer = encode([{ type: 2, path: "/项目/файл.txt" }])
    expect(decode(buffer, buffer.length)).toEqual([{ type: "update", path: "/项目/файл.txt" }])
  })

  test("an unknown type byte is DROPPED, never guessed into an event", () => {
    const buffer = encode([
      { type: 9, path: "/mystery.txt" },
      { type: 1, path: "/real.txt" },
    ])
    expect(decode(buffer, buffer.length)).toEqual([{ type: "create", path: "/real.txt" }])
  })

  test("an empty drain is an empty list", () => {
    expect(decode(new Uint8Array(64), 0)).toEqual([])
  })
})
