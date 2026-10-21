import { describe, expect, test } from "bun:test"
import fsSync from "node:fs"
import path from "node:path"
import zlib from "node:zlib"
import { Global } from "../global"
import { LogFile } from "./log-file"
import { tmpdir } from "../../test/fixture/tmpdir"

const DAY = 24 * 60 * 60 * 1000
const line = (index: number) => `timestamp=2026-08-07T00:00:00.000Z level=INFO run=test seq=${index}\n`

function plant(directory: string, name: string, time: number, bytes: number, compressed = true) {
  const file = path.join(directory, `${name}-${LogFile.stampOf(new Date(time))}.log${compressed ? ".gz" : ""}`)
  fsSync.writeFileSync(file, Buffer.alloc(bytes, 0x61))
  return file
}

const names = (directory: string) => fsSync.readdirSync(directory).sort()

describe("the filename grammar is the contract", () => {
  test("a stamp is Windows-legal and sorts chronologically", () => {
    const stamp = LogFile.stampOf(new Date("2026-08-07T22:13:14.123Z"))
    expect(stamp).toBe("20260807T221314123Z")
    expect(stamp).not.toContain(":")
    expect(LogFile.timeOfStamp(stamp)).toBe(Date.parse("2026-08-07T22:13:14.123Z"))

    const times = [
      Date.parse("2025-12-31T23:59:59.999Z"),
      Date.parse("2026-01-01T00:00:00.000Z"),
      Date.parse("2026-08-07T22:13:14.123Z"),
      Date.parse("2026-08-07T22:13:14.124Z"),
      Date.parse("2026-09-01T00:00:00.000Z"),
    ]
    const shuffled = [times[3]!, times[0]!, times[4]!, times[1]!, times[2]!]
    expect(shuffled.map((t) => LogFile.stampOf(new Date(t))).sort()).toEqual(
      times.map((t) => LogFile.stampOf(new Date(t))),
    )
  })

  test("segmentsIn reads only our segments, oldest first — and a foreign file is not one", async () => {
    await using dir = await tmpdir()
    const old = plant(dir.path, "novaclaw", Date.parse("2026-01-01T00:00:00.000Z"), 10)
    const recent = plant(dir.path, "novaclaw", Date.parse("2026-08-01T00:00:00.000Z"), 20, false)
    fsSync.writeFileSync(path.join(dir.path, "novaclaw.log"), "active")
    fsSync.writeFileSync(path.join(dir.path, "novaclaw-notastamp.log.gz"), "x")
    fsSync.writeFileSync(path.join(dir.path, "novaclaw-20260801T000000000Z.log.gz.tmp"), "x")
    fsSync.writeFileSync(path.join(dir.path, "other-20260801T000000000Z.log.gz"), "x")

    const found = LogFile.segmentsIn(dir.path, "novaclaw")
    expect(found.map((segment) => segment.file)).toEqual([old, recent])
    expect(found[0]!.compressed).toBe(true)
    expect(found[1]!.compressed).toBe(false)
    expect(found[1]!.bytes).toBe(20)

    expect(LogFile.segmentsIn(path.join(dir.path, "does-not-exist"), "novaclaw")).toEqual([])
  })
})

describe("rotation", () => {
  test("the active segment stays plain; the rotated one is gzipped and zcat-readable", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const writer = LogFile.open({ file, segmentBytes: 400 })
    for (let index = 0; index < 20; index++) writer.write(line(index), true)
    await writer.idle()
    writer.close()

    expect(writer.rotations).toBeGreaterThanOrEqual(1)
    const segments = LogFile.segmentsIn(dir.path, "novaclaw")
    expect(segments.length).toBeGreaterThanOrEqual(1)
    expect(segments.every((segment) => segment.compressed)).toBe(true)

    const restored = segments
      .map((segment) => zlib.gunzipSync(fsSync.readFileSync(segment.file)).toString("utf8"))
      .join("")
    const all = restored + fsSync.readFileSync(file, "utf8")
    for (let index = 0; index < 20; index++) expect(all).toContain(`seq=${index}\n`)
    expect(fsSync.readFileSync(file, "utf8").startsWith("timestamp=")).toBe(true)
    expect(fsSync.readdirSync(dir.path).some((entry) => entry.endsWith(".tmp"))).toBe(false)
  })

  test("a segment under the size stays put (negative control)", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const writer = LogFile.open({ file, segmentBytes: 8 * 1024 * 1024 })
    for (let index = 0; index < 20; index++) writer.write(line(index), true)
    await writer.idle()
    writer.close()

    expect(writer.rotations).toBe(0)
    expect(LogFile.segmentsIn(dir.path, "novaclaw")).toEqual([])
    expect(names(dir.path)).toEqual(["novaclaw.log"])
  })

  test("close BEFORE rename — the unguarded twin silently writes into the sealed segment", async () => {
    await using dir = await tmpdir()

    const raw = path.join(dir.path, "raw.log")
    const sealed = path.join(dir.path, "raw-sealed.log")
    fsSync.writeFileSync(raw, "")
    const fd = fsSync.openSync(raw, "a")
    fsSync.renameSync(raw, sealed)
    fsSync.writeSync(fd, "after-rotation\n")
    fsSync.closeSync(fd)
    expect(fsSync.readFileSync(sealed, "utf8")).toContain("after-rotation")
    expect(fsSync.existsSync(raw)).toBe(false)

    const file = path.join(dir.path, "novaclaw.log")
    const writer = LogFile.open({ file, segmentBytes: 8 * 1024 * 1024 })
    writer.write(line(0), true)
    writer.rotate()
    writer.write("after-rotation\n", true)
    await writer.idle()
    writer.close()

    expect(fsSync.readFileSync(file, "utf8")).toBe("after-rotation\n")
    const segments = LogFile.segmentsIn(dir.path, "novaclaw")
    expect(segments).toHaveLength(1)
    expect(zlib.gunzipSync(fsSync.readFileSync(segments[0]!.file)).toString("utf8")).toBe(line(0))
  })

  test("a refused rename does not lose lines, and the bound is still mechanical", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    let renames = 0
    const renameFn = () => {
      renames++
      throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" })
    }
    expect(() => renameFn()).toThrow("EBUSY")
    renames = 0

    const writer = LogFile.open({ file, segmentBytes: 200, renameFn })
    for (let index = 0; index < 40; index++) writer.write(line(index), true)
    await writer.idle()

    expect(renames).toBeGreaterThan(0)
    expect(writer.rotationsBlocked).toBe(renames)
    expect(writer.rotations).toBe(0)
    expect(fsSync.readFileSync(file, "utf8")).toContain("seq=39")
    expect(writer.truncations).toBeGreaterThan(0)
    expect(fsSync.statSync(file).size).toBeLessThan(200 * LogFile.ROTATION_STUCK_MULTIPLE + 4096)
    writer.close()
  })
})

describe("retention — one bound, enforced over the directory", () => {
  test("the byte budget evicts oldest-first and never the active segment", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const now = Date.parse("2026-08-07T00:00:00.000Z")
    const oldest = plant(dir.path, "novaclaw", now - 3 * DAY, 1000)
    const middle = plant(dir.path, "novaclaw", now - 2 * DAY, 1000)
    const newest = plant(dir.path, "novaclaw", now - 1 * DAY, 1000)

    const writer = LogFile.open({ file, totalBytes: 2500, now: () => new Date(now) })
    writer.write(line(0), true)
    writer.sweep()
    writer.close()

    expect(fsSync.existsSync(oldest)).toBe(false)
    expect(fsSync.existsSync(middle)).toBe(true)
    expect(fsSync.existsSync(newest)).toBe(true)
    expect(fsSync.existsSync(file)).toBe(true)
  })

  test("age evicts even when the budget is nowhere near — and both directions are controlled", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const now = Date.parse("2026-08-07T00:00:00.000Z")
    const stale = plant(dir.path, "novaclaw", now - 40 * DAY, 10)
    const fresh = plant(dir.path, "novaclaw", now - 1 * DAY, 10)

    const writer = LogFile.open({ file, totalBytes: 1024 * 1024, maxAgeMs: 30 * DAY, now: () => new Date(now) })
    writer.sweep()
    writer.close()

    expect(fsSync.existsSync(stale)).toBe(false)
    expect(fsSync.existsSync(fresh)).toBe(true)
  })

  test("an already-open writer reads a changed retention window at the sweep point", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const now = Date.parse("2026-08-07T00:00:00.000Z")
    const segment = plant(dir.path, "novaclaw", now - 10 * DAY, 10)
    let retention = 30 * DAY
    const writer = LogFile.open({
      file,
      totalBytes: 1024 * 1024,
      maxAgeMs: () => retention,
      now: () => new Date(now),
    })

    expect(writer.sweep()).toBe(0)
    expect(fsSync.existsSync(segment)).toBe(true)
    retention = 7 * DAY
    expect(writer.sweep()).toBe(10)
    expect(fsSync.existsSync(segment)).toBe(false)
    writer.close()
  })

  test("nothing is swept when the directory is inside both limits (negative control)", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const now = Date.parse("2026-08-07T00:00:00.000Z")
    plant(dir.path, "novaclaw", now - 3 * DAY, 1000)
    plant(dir.path, "novaclaw", now - 2 * DAY, 1000)
    const writer = LogFile.open({ file, totalBytes: 1024 * 1024, maxAgeMs: 30 * DAY, now: () => new Date(now) })
    expect(writer.sweep()).toBe(0)
    writer.close()
    expect(LogFile.segmentsIn(dir.path, "novaclaw")).toHaveLength(2)
  })

  test("opening the log sweeps, so a quiet instance still honours the age limit", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const now = Date.parse("2026-08-07T00:00:00.000Z")
    const stale = plant(dir.path, "novaclaw", now - 40 * DAY, 10)
    const fresh = plant(dir.path, "novaclaw", now - 1 * DAY, 10)

    const writer = LogFile.open({ file, maxAgeMs: 30 * DAY, now: () => new Date(now) })
    writer.close()

    expect(fsSync.existsSync(stale)).toBe(false)
    expect(fsSync.existsSync(fresh)).toBe(true)
    expect(writer.rotations).toBe(0)
  })

  test("an active segment older than the age limit is sealed on the write path — the size-only twin is not", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const start = Date.parse("2026-06-01T00:00:00.000Z")
    let clock = start
    const writer = LogFile.open({
      file,
      segmentBytes: 8 * 1024 * 1024,
      maxAgeMs: 30 * DAY,
      now: () => new Date(clock),
    })
    writer.write("timestamp=2026-06-01T00:00:00.000Z level=INFO run=a message=first\n", true)

    clock = start + 29 * DAY
    writer.write("timestamp=x level=INFO run=a message=middle\n", true)
    expect(writer.rotations).toBe(0)
    expect(writer.rotationsByAge).toBe(0)

    clock = start + 31 * DAY
    writer.write("timestamp=y level=INFO run=a message=late\n", true)
    await writer.idle()
    expect(writer.rotations).toBe(1)
    expect(writer.rotationsByAge).toBe(1)
    clock = start + 31 * DAY + 1000
    writer.write("timestamp=z level=INFO run=a message=after\n", true)
    expect(writer.rotations).toBe(1)
    writer.close()
    await writer.idle()
    expect(LogFile.segmentsIn(dir.path, "novaclaw")).toHaveLength(1)
  })

  test("a segment inherited from an earlier run ages from ITS OWN first line, not from this boot", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const now = Date.parse("2026-08-07T00:00:00.000Z")
    const old = new Date(now - 40 * DAY).toISOString()
    fsSync.writeFileSync(file, `timestamp=${old} level=INFO run=old message=ancient\n`)

    const writer = LogFile.open({ file, segmentBytes: 8 * 1024 * 1024, maxAgeMs: 30 * DAY, now: () => new Date(now) })
    await writer.idle()
    writer.close()
    await writer.idle()

    expect(writer.rotationsByAge).toBe(1)
    expect(LogFile.segmentsIn(dir.path, "novaclaw")).toHaveLength(1)

    await using fresh = await tmpdir()
    const freshFile = path.join(fresh.path, "novaclaw.log")
    const recent = new Date(now - 1 * DAY).toISOString()
    fsSync.writeFileSync(freshFile, `timestamp=${recent} level=INFO run=new message=recent\n`)
    const control = LogFile.open({
      file: freshFile,
      segmentBytes: 8 * 1024 * 1024,
      maxAgeMs: 30 * DAY,
      now: () => new Date(now),
    })
    control.close()
    expect(control.rotationsByAge).toBe(0)
    expect(LogFile.segmentsIn(fresh.path, "novaclaw")).toHaveLength(0)
  })

  test("firstLineTime reads the FIRST line's timestamp, and says nothing rather than guessing", async () => {
    await using dir = await tmpdir()
    const at = "2026-07-04T05:06:07.008Z"
    const good = path.join(dir.path, "good.log")
    fsSync.writeFileSync(good, `timestamp=${at} level=INFO run=a message=hello\ntimestamp=2026-08-01T00:00:00.000Z\n`)
    expect(LogFile.firstLineTime(good)).toBe(Date.parse(at))

    const empty = path.join(dir.path, "empty.log")
    fsSync.writeFileSync(empty, "")
    expect(LogFile.firstLineTime(empty)).toBeUndefined()
    const prose = path.join(dir.path, "prose.log")
    fsSync.writeFileSync(prose, "this is not logfmt at all\n")
    expect(LogFile.firstLineTime(prose)).toBeUndefined()
    const nonsense = path.join(dir.path, "nonsense.log")
    fsSync.writeFileSync(nonsense, "timestamp=not-a-date level=INFO\n")
    expect(LogFile.firstLineTime(nonsense)).toBeUndefined()
    const huge = path.join(dir.path, "huge.log")
    fsSync.writeFileSync(huge, `timestamp=${at} message=${"x".repeat(20000)}\n`)
    expect(LogFile.firstLineTime(huge)).toBeUndefined()
    expect(LogFile.firstLineTime(path.join(dir.path, "absent.log"))).toBeUndefined()
  })

  test("an abandoned .gz.tmp is swept only past its grace period", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const now = Date.now()
    const abandoned = path.join(dir.path, "novaclaw-20260101T000000000Z.log.gz.tmp")
    const inFlight = path.join(dir.path, "novaclaw-20260102T000000000Z.log.gz.tmp")
    fsSync.writeFileSync(abandoned, "half a gzip")
    fsSync.writeFileSync(inFlight, "half a gzip")
    const stale = new Date(now - LogFile.TMP_GRACE_MS - 60_000)
    fsSync.utimesSync(abandoned, stale, stale)

    const writer = LogFile.open({ file, totalBytes: 1024 * 1024, maxAgeMs: 30 * DAY })
    writer.sweep()
    writer.close()

    expect(fsSync.existsSync(abandoned)).toBe(false)
    expect(fsSync.existsSync(inFlight)).toBe(true)
  })

  test("🔴 a file the writer's grammar does not own is COUNTED in the ceiling and swept", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const now = Date.parse("2026-08-07T00:00:00.000Z")
    const oldest = plant(dir.path, "novaclaw", now - 3 * DAY, 1000)
    const middle = plant(dir.path, "novaclaw", now - 2 * DAY, 1000)
    const newest = plant(dir.path, "novaclaw", now - 1 * DAY, 1000)
    const snapshot = path.join(dir.path, "heap-1234-20260805T000000000Z.heapsnapshot")
    fsSync.writeFileSync(snapshot, Buffer.alloc(4000, 0x61))
    const stamped = new Date(now - 2 * DAY)
    fsSync.utimesSync(snapshot, stamped, stamped)

    const writer = LogFile.open({ file, totalBytes: 5000, maxAgeMs: 30 * DAY, now: () => new Date(now) })
    writer.close()

    expect(fsSync.existsSync(snapshot)).toBe(false)
    expect([oldest, middle, newest].map((segment) => fsSync.existsSync(segment))).toEqual([true, true, true])
    expect(fsSync.existsSync(file)).toBe(true)
  })

  test("residue past the age limit goes; a peer's write in flight stays (both directions)", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const now = Date.now()
    const abandoned = path.join(dir.path, "heap-1-abandoned.heapsnapshot")
    const inFlight = path.join(dir.path, "heap-2-inflight.heapsnapshot")
    fsSync.writeFileSync(abandoned, Buffer.alloc(64, 0x61))
    fsSync.writeFileSync(inFlight, Buffer.alloc(64, 0x61))
    const stale = new Date(now - LogFile.TMP_GRACE_MS - 60_000)
    fsSync.utimesSync(abandoned, stale, stale)

    const writer = LogFile.open({ file, totalBytes: 10, maxAgeMs: 30 * DAY })
    writer.sweep()
    writer.close()

    expect(fsSync.existsSync(abandoned)).toBe(false)
    expect(fsSync.existsSync(inFlight)).toBe(true)
  })

  test("NEGATIVE CONTROL: residue inside both limits is counted and left alone", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const now = Date.parse("2026-08-07T00:00:00.000Z")
    const keep = path.join(dir.path, "heap-1234-20260806T000000000Z.heapsnapshot")
    fsSync.writeFileSync(keep, Buffer.alloc(4000, 0x61))
    const stamped = new Date(now - 2 * DAY)
    fsSync.utimesSync(keep, stamped, stamped)

    const writer = LogFile.open({ file, totalBytes: 1024 * 1024, maxAgeMs: 30 * DAY, now: () => new Date(now) })
    expect(writer.sweep()).toBe(0)
    writer.close()
    expect(fsSync.existsSync(keep)).toBe(true)
    expect(LogFile.residueIn(dir.path, "novaclaw").map((entry) => entry.bytes)).toEqual([4000])
  })
})

describe("logging never takes the instance down", () => {
  test("an unwritable directory degrades instead of throwing — with the raw twin proving it bites", async () => {
    await using dir = await tmpdir()
    const blocker = path.join(dir.path, "log")
    fsSync.writeFileSync(blocker, "not a directory")
    const file = path.join(blocker, "novaclaw.log")

    expect(() => fsSync.mkdirSync(blocker, { recursive: true })).toThrow()
    expect(() => fsSync.openSync(file, "a")).toThrow()

    const reasons: string[] = []
    const writer = LogFile.open({ file, onDegrade: (reason) => reasons.push(reason) })
    expect(writer.available).toBe(false)
    expect(writer.write(line(0))).toBe(false)
    expect(writer.dropped).toBe(1)
    expect(reasons).toHaveLength(1)
    expect(reasons[0]!.length).toBeGreaterThan(0)
    expect(() => writer.flush()).not.toThrow()
    expect(() => writer.rotate()).not.toThrow()
    expect(() => writer.sweep()).not.toThrow()
    expect(() => writer.close()).not.toThrow()
  })

  test("a full disk mid-run degrades once, spills the pending lines, and keeps the process alive", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    let calls = 0
    let poisoned = false
    const appendFn = (fd: number, chunk: Buffer) => {
      calls++
      if (poisoned) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" })
      let offset = 0
      while (offset < chunk.length) offset += fsSync.writeSync(fd, chunk, offset, chunk.length - offset)
    }

    const reasons: string[] = []
    const writer = LogFile.open({ file, appendFn, mirrored: true, onDegrade: (reason) => reasons.push(reason) })
    writer.write(line(0), true)
    expect(calls).toBe(1)
    expect(writer.available).toBe(true)
    expect(fsSync.readFileSync(file, "utf8")).toBe(line(0))

    poisoned = true
    for (let attempt = 1; attempt < LogFile.APPEND_RETRY_LIMIT; attempt++) {
      expect(() => writer.write(line(attempt), true)).not.toThrow()
      expect(writer.available).toBe(true)
      expect(reasons).toHaveLength(0)
    }
    expect(() => writer.write(line(98), true)).not.toThrow()
    expect(writer.available).toBe(false)
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toContain("ENOSPC")

    expect(writer.write(line(99))).toBe(false)
    expect(writer.write(line(100))).toBe(false)
    expect(reasons).toHaveLength(1)
    expect(writer.dropped).toBe(2)
    writer.close()
    expect(fsSync.readFileSync(file, "utf8")).toBe(line(0))
  })

  test("a refused truncation still leaves a usable handle — the branch whose failure is swallowed", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    let truncates = 0
    const truncateFn = () => {
      truncates++
      throw Object.assign(new Error("EPERM: operation not permitted, truncate"), { code: "EPERM" })
    }
    expect(() => truncateFn()).toThrow("EPERM")
    truncates = 0

    const writer = LogFile.open({
      file,
      segmentBytes: 200,
      renameFn: () => {
        throw Object.assign(new Error("EBUSY"), { code: "EBUSY" })
      },
      truncateFn,
    })
    for (let index = 0; index < 40; index++) writer.write(line(index), true)

    expect(truncates).toBeGreaterThan(0)
    expect(writer.truncations).toBe(0)
    expect(writer.available).toBe(true)
    writer.write("still-alive\n", true)
    expect(fsSync.readFileSync(file, "utf8")).toContain("still-alive")
    writer.close()
  })

  test("a line logged after close goes to stderr rather than into a buffer nobody will flush", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    const writer = LogFile.open({ file })
    writer.write(line(0), true)
    writer.close()

    expect(writer.write(line(1))).toBe(false)
    expect(writer.dropped).toBe(1)
    expect(fsSync.readFileSync(file, "utf8")).toBe(line(0))
  })

  test("a failing gzip leaves the plain segment readable and no half-written .gz", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    let compressions = 0
    const compress = () => {
      compressions++
      throw new Error("zlib exploded")
    }
    expect(() => compress()).toThrow("zlib exploded")
    compressions = 0

    const writer = LogFile.open({ file, segmentBytes: 200, compress })
    for (let index = 0; index < 20; index++) writer.write(line(index), true)
    await writer.idle()
    writer.close()

    expect(compressions).toBeGreaterThan(0)
    const segments = LogFile.segmentsIn(dir.path, "novaclaw")
    expect(segments.length).toBeGreaterThan(0)
    expect(segments.every((segment) => segment.compressed)).toBe(false)
    expect(fsSync.readFileSync(segments[0]!.file, "utf8")).toContain("seq=0")
    expect(names(dir.path).some((entry) => entry.endsWith(".tmp"))).toBe(false)
    const all =
      segments.map((segment) => fsSync.readFileSync(segment.file, "utf8")).join("") + fsSync.readFileSync(file, "utf8")
    for (let index = 0; index < 20; index++) expect(all).toContain(`seq=${index}\n`)
  })

  test("a torn write costs the last line and nothing else", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "novaclaw.log")
    let tear = false
    const appendFn = (fd: number, chunk: Buffer) => {
      if (!tear) {
        let offset = 0
        while (offset < chunk.length) offset += fsSync.writeSync(fd, chunk, offset, chunk.length - offset)
        return
      }
      fsSync.writeSync(fd, chunk, 0, Math.floor(chunk.length / 2))
      throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" })
    }

    const writer = LogFile.open({ file, appendFn, mirrored: true })
    writer.write(line(0), true)
    writer.write(line(1), true)
    tear = true
    writer.write("timestamp=torn level=INFO run=test tail=yes\n", true)
    writer.close()

    const lines = fsSync.readFileSync(file, "utf8").split("\n")
    expect(lines[0]! + "\n").toBe(line(0))
    expect(lines[1]! + "\n").toBe(line(1))
    expect(lines[2]!.startsWith("timestamp=torn")).toBe(true)
    expect(lines[2]!.endsWith("tail=yes")).toBe(false)
    expect(writer.available).toBe(false)
  })
})

describe("the short-lived CLI flushes — the filed defect, closed", () => {
  test("a process that exits inside the scope still writes its lines; Logger.toFile writes none", async () => {
    await using dir = await tmpdir()
    const writerFile = path.join(dir.path, "novaclaw.log")
    const controlFile = path.join(dir.path, "control.log")
    const fixture = path.join(import.meta.dir, "..", "..", "test", "fixture", "log-flush-exit.ts")

    const child = Bun.spawn([process.execPath, fixture, writerFile, controlFile], {
      env: { ...process.env, NOVACLAW_PRINT_LOGS: "0" },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    const reported = stdout.trim().split("\n").at(-1) ?? ""
    if (!reported.startsWith("{"))
      throw new Error(`the flush fixture printed no report (exit ${exitCode}).\n${stdout}\n${stderr}`)
    const before = JSON.parse(reported) as { writerBeforeExit: number; controlBeforeExit: number }

    expect(exitCode).toBe(0)
    expect(before.writerBeforeExit).toBe(0)
    expect(before.controlBeforeExit).toBe(0)

    expect(fsSync.readFileSync(controlFile, "utf8")).toBe("")

    const written = fsSync.readFileSync(writerFile, "utf8")
    expect(written).toContain('message="flush-on-exit probe"')
    expect(written).toContain("run=exitrun")
    expect(written.endsWith("\n")).toBe(true)
  })
})

describe("design principle 11 — where the bytes land on a machine that is not this one", () => {
  test("the log directory is inside the instance home and is never the drive root", () => {
    const data = Global.Path.data.replaceAll("\\", "/")
    const log = Global.Path.log.replaceAll("\\", "/")
    expect(log.startsWith(data)).toBe(true)
    expect(log.split("/").filter(Boolean).length).toBeGreaterThan(1)
  })

  test("a writer puts every segment beside its active file and nowhere else", async () => {
    await using dir = await tmpdir()
    const home = path.join(dir.path, "home", "log")
    const file = path.join(home, "novaclaw.log")
    const writer = LogFile.open({ file, segmentBytes: 200 })
    for (let index = 0; index < 20; index++) writer.write(line(index), true)
    await writer.idle()
    writer.close()

    expect(fsSync.readdirSync(path.join(dir.path, "home"))).toEqual(["log"])
    expect(names(home).every((entry) => entry.startsWith("novaclaw"))).toBe(true)
    expect(fsSync.readdirSync(dir.path).sort()).toEqual(["home"])
  })
})

test("the timer-driven flush appends off the caller's thread, never through the blocking path", async () => {
  await using dir = await tmpdir()
  const file = path.join(dir.path, "novaclaw.log")
  const blocking: number[] = []
  const offThread: number[] = []
  const writer = LogFile.open({
    file,
    flushMs: 5,
    appendFn: () => {
      blocking.push(1)
      throw new Error("the steady state must not use the blocking append")
    },
    appendAsyncFn: async (_fd, chunk) => {
      offThread.push(chunk.length)
      return chunk.length
    },
  })

  writer.write("a steady-state line")
  let ticks = 0
  const ticker = setInterval(() => {
    ticks += 1
  }, 5)
  await new Promise((resolve) => setTimeout(resolve, 60))
  clearInterval(ticker)

  expect(blocking).toHaveLength(0)
  expect(offThread.length).toBeGreaterThan(0)
  expect(ticks).toBeGreaterThan(2)
  expect(writer.available).toBe(true)
  expect(writer.dropped).toBe(0)
  writer.close()
})

test("a synchronous flush does not lose a line that is still in flight", async () => {
  await using dir = await tmpdir()
  const file = path.join(dir.path, "novaclaw.log")
  let release = (): void => undefined
  const inFlight = new Promise<number>((resolve) => {
    release = () => resolve(7)
  })
  const writer = LogFile.open({
    file,
    flushMs: 5,
    appendAsyncFn: () => inFlight,
  })

  writer.write("the line that must not be lost")
  await new Promise((resolve) => setTimeout(resolve, 30))
  writer.flush()
  expect(fsSync.readFileSync(file, "utf8")).toContain("the line that must not be lost")
  release()
  writer.close()
})
