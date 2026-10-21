import { afterEach, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { OutputSink } from "./output-sink"

const directories: string[] = []
const scratch = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-output-sink-"))
  directories.push(directory)
  return directory
}
afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true })
})

test("a stalled reader costs a bounded queue and a count, never a blocked writer, and is named on resume", async () => {
  const delivered: string[] = []
  let release: (() => void) | undefined
  const sink = OutputSink.withDelivery(
    (chunk, done) => {
      delivered.push(chunk.toString())
      release = () => done()
    },
    { queueBytes: 1_000 },
  )
  sink.write("first\n")
  for (let index = 0; index < 100; index++) sink.write("x".repeat(100))
  expect(delivered).toEqual(["first\n"])
  expect(sink.stats().droppedBytes).toBe(9_000)
  release!()
  await Bun.sleep(0)
  expect(delivered[1]).toBe("x".repeat(1_000))
  release!()
  sink.write("after\n")
  await Bun.sleep(0)
  expect(delivered[2]).toBe("[output] 9000 bytes were dropped here while nothing was reading this stream\nafter\n")
  release!()
  expect(await sink.flushed(100)).toBe(true)
})

test("a stream that failed stops taking writes and counts them, so a closed reader costs nothing", async () => {
  let calls = 0
  const sink = OutputSink.withDelivery((_chunk, done) => {
    calls++
    done(new Error("broken pipe"))
  })
  sink.write("one\n")
  sink.write("two\n")
  expect(calls).toBe(1)
  expect(sink.stats()).toMatchObject({ broken: true, droppedBytes: 8, writtenBytes: 0 })
  expect(await sink.flushed(100)).toBe(true)
})

test("the file sink appends in order, creates its folder and rotates at its size", async () => {
  const file = path.join(scratch(), "log", "server.log")
  const sink = OutputSink.toFile(file, { rotateBytes: 10 })
  sink.write("12345678\n")
  sink.write("abc\n")
  sink.write("def\n")
  expect(await sink.flushed(2_000)).toBe(true)
  expect(fs.readFileSync(`${file}.1`, "utf8")).toBe("12345678\n")
  expect(fs.readFileSync(file, "utf8")).toBe("abc\ndef\n")
})

test("🔴 a writer whose parent stops draining keeps running through the sink, and freezes without it", async () => {
  const directory = scratch()
  const fixture = path.resolve(import.meta.dir, "../../test/fixtures/output-sink-writer.ts")
  const run = (mode: "direct" | "sink") => {
    const ticks = path.join(directory, `${mode}.ticks`)
    fs.writeFileSync(ticks, "")
    const child = Bun.spawn([process.execPath, fixture, mode, ticks], { stdin: "ignore", stdout: "ignore", stderr: "pipe" })
    const reader = child.stderr.getReader()
    void (async () => {
      for (;;) if ((await reader.read()).done) return
    })()
    return { child, ticks }
  }
  const direct = run("direct")
  const sink = run("sink")
  await Bun.sleep(1_500)
  const count = (file: string) => fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length
  const before = { direct: count(direct.ticks), sink: count(sink.ticks) }
  Bun.sleepSync(3_000)
  const after = { direct: count(direct.ticks), sink: count(sink.ticks) }
  direct.child.kill()
  sink.child.kill()
  await Promise.all([direct.child.exited, sink.child.exited])
  expect(before.sink).toBeGreaterThan(2)
  expect(after.sink - before.sink).toBeGreaterThanOrEqual(10)
  expect(after.direct - before.direct).toBeLessThanOrEqual(2)
}, 20_000)
