import { expect, test } from "bun:test"
import { OutputSink } from "@novaclaw/core/util/output-sink"
import { ServeOutput } from "./serve-output"

const recording = () => {
  const chunks: string[] = []
  const sink = OutputSink.withDelivery((chunk, done) => {
    chunks.push(chunk.toString())
    done()
  })
  return { chunks, sink }
}

const streamOf = (...parts: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part))
      controller.close()
    },
  })

test("the server's stderr reaches the parent unchanged and the log file one stamped line at a time", async () => {
  const out = recording()
  const err = recording()
  const log = recording()
  const output = ServeOutput.make(() => ({ out: out.sink, err: err.sink, log: log.sink }))
  const lines: string[] = []
  await output.forward(streamOf("[stage] mark:turn", "-start\n[beat-probe] pid=1\n", "tail without newline"), "err", (line) =>
    lines.push(line),
  )
  expect(err.chunks.join("")).toBe("[stage] mark:turn-start\n[beat-probe] pid=1\ntail without newline")
  expect(out.chunks).toEqual([])
  expect(lines).toEqual(["[stage] mark:turn-start", "[beat-probe] pid=1", "tail without newline"])
  const logged = log.chunks.join("").trimEnd().split("\n")
  expect(logged).toHaveLength(3)
  for (const [index, line] of lines.entries()) expect(logged[index]).toMatch(new RegExp(`^\\d{4}-\\d{2}-\\d{2}T[^ ]+ ${line.replace(/[[\]]/g, "\\$&")}$`))
})

test("the watchdog's own notes go to the parent stream they belong to and to the log file", async () => {
  const out = recording()
  const err = recording()
  const log = recording()
  const output = ServeOutput.make(() => ({ out: out.sink, err: err.sink, log: log.sink }))
  output.say("[supervise] server child started (pid 7)")
  output.warn("[supervise] server missed 3 health checks")
  await output.flush()
  expect(out.chunks.join("")).toBe("[supervise] server child started (pid 7)\n")
  expect(err.chunks.join("")).toBe("[supervise] server missed 3 health checks\n")
  expect(log.chunks.join("")).toContain(" [supervise] server child started (pid 7)\n")
  expect(log.chunks.join("")).toContain(" [supervise] server missed 3 health checks\n")
})

test("a startup failure is recorded in the log file only, since the error itself already reaches the parent", async () => {
  const out = recording()
  const err = recording()
  const log = recording()
  const output = ServeOutput.make(() => ({ out: out.sink, err: err.sink, log: log.sink }))
  output.record("startup failed: Another NovaClaw is already running against this database")
  await output.flush()
  expect(out.chunks).toEqual([])
  expect(err.chunks).toEqual([])
  expect(log.chunks.join("")).toMatch(/^\d{4}-\d{2}-\d{2}T\S+ startup failed: Another NovaClaw is already running/)
})
