import { expect, test } from "bun:test"
import { ReapRecord } from "./reap-record"
import { ProcessProbe } from "./process-probe"

test("the stderr tail keeps the newest lines, joins split chunks and remembers the last line of each mark", () => {
  const tail = ReapRecord.tail()
  tail.push("[stage] mark:turn-start at=1\n[lock] taking stmt=upd")
  tail.push("ate x site=a\n")
  for (let index = 0; index < ReapRecord.TAIL_LINES; index++) tail.push(`[beat-probe] n=${index}\n`)
  tail.push("[stage] mark:after-prepare")
  expect(tail.lines()).toHaveLength(ReapRecord.TAIL_LINES + 1)
  expect(tail.lines().at(-1)).toBe("[stage] mark:after-prepare")
  expect(tail.marks()["[stage]"]).toBe("[stage] mark:turn-start at=1")
  expect(tail.marks()["[lock]"]).toBe("[lock] taking stmt=update x site=a")
  expect(tail.marks()["[beat-probe]"]).toBe(`[beat-probe] n=${ReapRecord.TAIL_LINES - 1}`)
})

test("an outside reading of a Linux worker comes from /proc stat, io and wchan", () => {
  const stat = "4242 (novaclaw) S 1 4242 4242 0 -1 4194560 912 0 3 0 250 150 0 0 20 0 21 0 100 0 0"
  const io = "rchar: 9000\nwchar: 300\nsyscr: 40\nsyscw: 7\n"
  const reading = ProcessProbe.parseLinux(stat, io, "pipe_write", 5)
  expect(reading).toMatchObject({
    cpuMs: 4_000,
    readOps: 40,
    writeOps: 7,
    readBytes: 9000,
    writeBytes: 300,
    threads: 21,
    main: { state: "S", wait: "pipe_write" },
  })
})

test("the description names CPU, wake-ups, faults and I/O over the silence, then where the main thread sits", () => {
  const reading = (at: number, cpuMs: number, switches: number, hardFaults: number): ProcessProbe.Reading => ({
    at,
    cpuMs,
    readOps: 10,
    writeOps: 4,
    readBytes: 4096,
    writeBytes: 120,
    hardFaults,
    threads: 20,
    main: { state: "waiting", wait: "WrQueue", contextSwitches: switches, cpuMs },
  })
  expect(ProcessProbe.describe(reading(0, 100, 50, 3), reading(30_000, 100, 50, 900))).toBe(
    "over the last 30 s: 0 ms CPU, main thread woke 0 times, 897 hard page faults, 0 reads (0 bytes), 0 writes (0 bytes); main thread waiting (WrQueue); no child processes",
  )
  expect(ProcessProbe.describe(undefined, undefined)).toBe("the worker process could not be read from outside")
})

test("an outside reading of a Windows worker comes from one PowerShell query, with the I/O completion wait named", () => {
  const text =
    '{"cpuMs":98390,"readOps":111222,"writeOps":7024,"readBytes":447722059,"writeBytes":2777238,"pageFaults":1288474,' +
    '"privateBytes":679448576,"workingSetBytes":145752064,"threads":20,"state":"Wait","wait":"EventPairLow","mainCpuMs":53390}'
  expect(ProcessProbe.parseWindows(text, 7)).toEqual({
    at: 7,
    cpuMs: 98390,
    readOps: 111222,
    writeOps: 7024,
    readBytes: 447722059,
    writeBytes: 2777238,
    pageFaults: 1288474,
    privateBytes: 679448576,
    workingSetBytes: 145752064,
    threads: 20,
    main: { state: "waiting", wait: "WrQueue (I/O completion wait)", cpuMs: 53390 },
  })
  expect(ProcessProbe.parseWindows("not json", 7)).toBeUndefined()
})

test("trace marks stay in the post-mortem tail and out of the server log; real lines pass through whole", () => {
  const tail = ReapRecord.tail()
  expect(tail.push("[stage] mark:request-body tail=secret prompt\nTypeError: boom\n[lock] tak")).toBe("TypeError: boom\n")
  expect(tail.push("ing stmt=update x site=a\n[stall] {\"kind\":\"quiet\"}\n")).toBe("[stall] {\"kind\":\"quiet\"}\n")
  expect(tail.push("partial line without end")).toBe("")
  expect(tail.marks()["[lock]"]).toContain("taking stmt=update x")
  expect(tail.lines()).toContain("TypeError: boom")
})
