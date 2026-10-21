import { expect, test } from "bun:test"
import { OutputSink } from "@novaclaw/core/util/output-sink"
import { guardStdio } from "./stdio-guard"

test("a desktop stdio that is not a terminal is written through a sink that cannot block; a terminal is left alone", async () => {
  const original = () => {
    throw new Error("the guarded stream wrote synchronously")
  }
  const piped = { isTTY: false, fd: 2, write: original as never as (...args: never[]) => boolean }
  const terminal = { isTTY: true, fd: 1, write: original as never as (...args: never[]) => boolean }
  const delivered: string[] = []
  const guarded = guardStdio([piped, terminal], () =>
    OutputSink.withDelivery((chunk, done) => {
      delivered.push(chunk.toString())
      done()
    }),
  )
  expect(guarded).toBe(1)
  expect(terminal.write).toBe(original as never)
  let called = false
  const write = piped.write as unknown as (chunk: string, done: () => void) => boolean
  expect(write("[server] line\n", () => (called = true))).toBe(true)
  await Bun.sleep(0)
  expect(called).toBe(true)
  expect(delivered).toEqual(["[server] line\n"])
})
