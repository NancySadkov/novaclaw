import { describe, expect, test } from "bun:test"
import fsSync from "node:fs"
import path from "node:path"
import { LogRead } from "@novaclaw/core/observability/log-read"
import { LogFile } from "@novaclaw/core/observability/log-file"
import { tmpdir } from "./fixture/tmpdir"

const FIXTURE = path.join(import.meta.dir, "fixture", "log-usage-boot.ts")

interface Report {
  log: string
  writers: number
  content: string | null
}

async function boot(home: string, extra: Record<string, string> = {}): Promise<Report> {
  const child = Bun.spawn([process.execPath, FIXTURE], {
    env: { ...process.env, NOVACLAW_HOME: home, ...extra },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  const line = stdout.trim().split("\n").at(-1) ?? ""
  if (!line.startsWith("{"))
    throw new Error(`the fixture printed no report (exit ${exitCode}).\nstdout: ${stdout}\nstderr: ${stderr}`)
  return JSON.parse(line) as Report
}

function seedLog(home: string, hoursAgo: number, bytes: number): string {
  const directory = path.join(home, "data", "log")
  fsSync.mkdirSync(directory, { recursive: true })
  const file = path.join(directory, "novaclaw.log")
  const first = new Date(Date.now() - hoursAgo * 3_600_000).toISOString()
  const head = `timestamp=${first} level=INFO run=seed event=filesystem.watcher.start message="watcher backend"\n`
  const filler = `timestamp=${first} level=INFO run=seed message=${"x".repeat(120)}\n`
  let text = head
  while (Buffer.byteLength(text) + Buffer.byteLength(filler) <= bytes) text += filler
  fsSync.writeFileSync(file, text)
  return file
}

const columns = (line: string) => Object.fromEntries(LogRead.parse(line).columns)
const lineFor = (content: string, key: string) =>
  content.split("\n").find((raw) => raw.includes(`event=${key} `) || raw.endsWith(`event=${key}`))

describe("the boot-time log usage measurement", () => {
  test("a real Observability boot writes log.file.usage AND log.file.rate into novaclaw.log, from ONE writer", async () => {
    await using dir = await tmpdir()
    const file = seedLog(dir.path, 3, 40 * 1024)
    const seeded = fsSync.statSync(file).size

    const report = await boot(dir.path)

    expect(report.writers).toBe(1)

    expect(report.content).not.toBeNull()
    const content = report.content!
    const usage = lineFor(content, "log.file.usage")
    expect(usage).toBeDefined()
    const usageColumns = columns(usage!)
    expect(usageColumns["level"]).toBe("INFO")
    expect(usageColumns["message"]).toBe("log directory usage")
    expect(Number(usageColumns["log.active.bytes"])).toBe(seeded)
    expect(Number(usageColumns["log.bytes"])).toBe(seeded)
    expect(Number(usageColumns["log.segments"])).toBe(0)

    const rate = lineFor(content, "log.file.rate")
    expect(rate).toBeDefined()
    const rateColumns = columns(rate!)
    expect(Number(rateColumns["log.span.hours"])).toBeGreaterThanOrEqual(2.9)
    expect(Number(rateColumns["log.span.hours"])).toBeLessThanOrEqual(3.1)
    const perHour = Number(rateColumns["log.bytes.per.hour"])
    expect(perHour).toBeGreaterThan(seeded / 3.2)
    expect(perHour).toBeLessThan(seeded / 2.8)
  }, 60_000)

  test("NEGATIVE CONTROL: a second logger layer really does open a second writer", async () => {
    await using dir = await tmpdir()
    seedLog(dir.path, 3, 8 * 1024)
    const report = await boot(dir.path, { NOVACLAW_LOG_DOUBLE: "1" })
    expect(report.writers).toBe(2)
  }, 60_000)

  test("NEGATIVE CONTROL: too short a span emits the size line and NO rate line", async () => {
    await using dir = await tmpdir()
    seedLog(dir.path, 1 / 60, 8 * 1024)
    const report = await boot(dir.path)
    expect(report.content).not.toBeNull()
    expect(lineFor(report.content!, "log.file.usage")).toBeDefined()
    expect(lineFor(report.content!, "log.file.rate")).toBeUndefined()
  }, 60_000)
})

describe("LogRead.usage — the measurement itself", () => {
  test("counts rotated segments and the active file, and refuses a rate it cannot justify", async () => {
    await using dir = await tmpdir()
    const name = "novaclaw"
    const first = new Date(Date.now() - 4 * 3_600_000).toISOString()
    const active = `timestamp=${first} level=INFO run=a message=hello\n${"y".repeat(999)}\n`
    fsSync.writeFileSync(path.join(dir.path, `${name}.log`), active)
    const rotated = path.join(dir.path, `${name}-${LogFile.stampOf(new Date(Date.now() - 86_400_000))}.log.gz`)
    fsSync.writeFileSync(rotated, "z".repeat(500))

    const measured = LogRead.usage(dir.path, name)
    expect(measured.activeBytes).toBe(Buffer.byteLength(active))
    expect(measured.segments).toBe(1)
    expect(measured.bytes).toBe(Buffer.byteLength(active) + 500)
    expect(measured.spanHours!).toBeGreaterThan(3.9)
    expect(measured.bytesPerHour!).toBeGreaterThan(0)

    const absent = LogRead.usage(path.join(dir.path, "nope"), name)
    expect(absent).toEqual({ bytes: 0, activeBytes: 0, segments: 0 })

    await using other = await tmpdir()
    fsSync.writeFileSync(path.join(other.path, `${name}.log`), "this is not logfmt at all\n")
    const damaged = LogRead.usage(other.path, name)
    expect(damaged.activeBytes).toBeGreaterThan(0)
    expect(damaged.spanHours).toBeUndefined()
    expect(damaged.bytesPerHour).toBeUndefined()
  })
})
