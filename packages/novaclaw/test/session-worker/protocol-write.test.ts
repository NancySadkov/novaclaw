import { expect, test } from "bun:test"
import { Writable } from "node:stream"
import * as ProtocolWrite from "../../src/session-worker/protocol-write"

test("an asynchronous EPIPE reaches the protocol failure handler", async () => {
  const failures: Error[] = []
  const stream = new Writable({
    write(_chunk, _encoding, callback) {
      queueMicrotask(() => callback(Object.assign(new Error("broken pipe"), { code: "EPIPE" })))
    },
  })
  ProtocolWrite.observeErrors(stream, (error) => failures.push(error))
  ProtocolWrite.write(stream, "message\n", (error) => failures.push(error))

  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(failures.length).toBeGreaterThan(0)
  expect(failures.every((error) => error.message === "broken pipe")).toBe(true)
})

test("a synchronous write failure reaches the same handler, asynchronously", async () => {
  const failure = new Error("closed")
  let calls = 0
  const stream = {
    on() {
      return this
    },
    write(_chunk: unknown, callback: (error?: Error | null) => void) {
      calls++
      if (calls === 1) throw failure
      callback(null)
    },
  }
  const seen: Error[] = []
  await ProtocolWrite.write(stream as never, "message\n", (error) => {
    seen.push(error)
  })
  await ProtocolWrite.write(stream as never, "message\n", (error) => {
    seen.push(error)
  })
  expect(seen).toEqual([failure])
  expect(calls).toBe(2)
})
