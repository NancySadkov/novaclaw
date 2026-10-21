import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Logging } from "@novaclaw/core/observability/logging"
import { LogRead } from "@novaclaw/core/observability/log-read"
import { LogTool } from "@novaclaw/core/tool/log"
import { LogReadRequest, LogReadResult, MAX_FILTER_CHARS } from "@novaclaw/protocol/groups/log"
import { EVENTS, SUBSYSTEMS } from "@novaclaw/schema/log-events"
import { Log } from "@novaclaw/schema/log"
import { Effect, Logger, References, Stream } from "effect"
import {
  LOG_BAD_DURATION_KIND,
  LOG_FILTER_TOO_LONG_KIND,
  LOG_UNKNOWN_SUBSYSTEM_KIND,
  clampLimit,
  diagnosticArchive,
  read,
  refuse,
} from "./log"



const FIXTURE_EVENT = "worktree.start.command.failed" as const
const FIXTURE_SHAPE = {
  "worktree.start.kind": "id",
  "worktree.directory": "path",
  "worktree.cause": "text",
} as const

const SCOPE = "zzsentinelscopezz"
const DIRECTORY = "/zzsentineldirzz/projects"
const FAULT = "zzsentinelfaultzz: the foreign process said this"

function emit(effect: Effect.Effect<void>): string {
  const captured: string[] = []
  const capture = Logger.map(Logging.formatter("testrun0"), (line) => {
    captured.push(line)
  })
  Effect.runSync(
    effect.pipe(
      Effect.provide(Logger.layer([capture], { mergeWithExisting: false })),
      Effect.provideService(References.MinimumLogLevel, "Debug"),
    ),
  )
  return captured[0]!.trimEnd()
}

const fixtureLine = () =>
  emit(
    Log.event(FIXTURE_EVENT, {
      "worktree.start.kind": SCOPE,
      "worktree.directory": DIRECTORY,
      "worktree.cause": FAULT,
    }),
  )

const otherLine = () => emit(Log.event("log.file.usage", { "log.bytes": 1, "log.active.bytes": 1, "log.segments": 0 }))

function fixtureSource(lines: ReadonlyArray<string>): LogTool.Source {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-logread-"))
  fs.writeFileSync(path.join(directory, "novaclaw.log"), `${lines.join("\n")}\n`, "utf8")
  return { directory, name: "novaclaw", now: () => Date.now() }
}


describe("refusal 1 — the source is derived, and the wire cannot name another one", () => {
  test("the request schema declares no directory/file/path/name field", () => {
    const declared = Object.keys((LogReadRequest as unknown as { fields: Record<string, unknown> }).fields)
    expect(declared).toContain("plane")
    expect(declared).toContain("match")
    expect(declared.length).toBeGreaterThan(5)
    for (const forbidden of ["directory", "file", "path", "name", "source", "root", "segment"])
      expect(declared).not.toContain(forbidden)
  })

  test("the tool's instance source is the one answer, and it is not a parameter", () => {
    expect(LogTool.instanceSource().name).toBe("novaclaw")
    expect(typeof LogTool.instanceSource().directory).toBe("string")
  })
})

describe("diagnostic export", () => {
  test("streams only the bounded maintenance projection from the injected instance source", async () => {
    const source = fixtureSource([fixtureLine()])
    const chunks = await Effect.runPromise(diagnosticArchive(source).pipe(Stream.runCollect))
    const text = new TextDecoder().decode(Buffer.concat(Array.from(chunks, (chunk) => Buffer.from(chunk))))

    expect(text).toContain("projection=maintenance source=instance-log window=1d")
    expect(text).toContain("worktree.directory=‹user›")
    expect(text).not.toContain(DIRECTORY)
    expect(text).not.toContain(FAULT)
  })
})


describe("refusal 2 — a filter that names nothing is a 400, never an empty result", () => {
  test("an unknown subsystem is refused and the message names the real set", () => {
    const refusal = refuse({ subsystem: "nosuchsubsystem" })
    expect(refusal?.kind).toBe(LOG_UNKNOWN_SUBSYSTEM_KIND)
    expect(refusal?.field).toBe("subsystem")
    for (const name of Object.keys(SUBSYSTEMS)) expect(refusal?.message).toContain(name)
  })

  test("every declared subsystem passes, so the check above is not refusing everything", () => {
    for (const name of Object.keys(SUBSYSTEMS)) expect(refuse({ subsystem: name })).toBeUndefined()
    expect(Object.keys(SUBSYSTEMS).length).toBeGreaterThan(5)
  })

  test("an unparseable duration is refused; the real ones are not", () => {
    expect(refuse({ since: "yesterday" })?.kind).toBe(LOG_BAD_DURATION_KIND)
    expect(refuse({ since: "4h" })).toBeUndefined()
    expect(refuse({ since: "30m" })).toBeUndefined()
    expect(refuse({ since: "2d" })).toBeUndefined()
  })

  test("an oversize filter is refused per field, and one character under is not", () => {
    for (const field of ["key", "subsystem", "correlator", "match", "since"] as const) {
      const refusal = refuse({ [field]: "z".repeat(MAX_FILTER_CHARS + 1) })
      expect(refusal?.kind).toBe(LOG_FILTER_TOO_LONG_KIND)
      expect(refusal?.field).toBe(field)
    }
    expect(refuse({ match: "z".repeat(MAX_FILTER_CHARS) })).toBeUndefined()
  })

  test("limit is CLAMPED, not refused — a limit is a preference", () => {
    expect(clampLimit(undefined)).toBe(LogTool.DEFAULT_LIMIT)
    expect(clampLimit(10_000)).toBe(LogTool.MAX_LIMIT)
    expect(clampLimit(0)).toBe(1)
    expect(clampLimit(-5)).toBe(1)
    expect(clampLimit(Number.NaN)).toBe(LogTool.DEFAULT_LIMIT)
    expect(clampLimit(12)).toBe(12)
  })
})


describe("the plane projection is the class table, and the default is local", () => {
  test("the declaration this file leans on still carries all three shapes", () => {
    expect(EVENTS[FIXTURE_EVENT].attributes).toEqual(FIXTURE_SHAPE)
  })

  test("local returns the user's own words; maintenance withholds them and NAMES the class", () => {
    const source = fixtureSource([fixtureLine()])

    const local = read({}, source)
    expect(local.plane).toBe("local")
    expect(local.lines).toBe(1)
    expect(local.text).toContain(SCOPE)
    expect(local.text).toContain(DIRECTORY)
    expect(local.text).toContain("zzsentinelfaultzz")

    const maintenance = read({ plane: "maintenance" }, source)
    expect(maintenance.lines).toBe(1)
    expect(maintenance.text).not.toContain(DIRECTORY)
    expect(maintenance.text).not.toContain("zzsentinelfaultzz")
    expect(maintenance.text).toContain("worktree.directory=‹user›")
    expect(maintenance.text).toContain("worktree.cause=‹user›")
    expect(maintenance.text).toContain(SCOPE)
    expect(maintenance.text).toContain(`event=${FIXTURE_EVENT}`)
    expect(maintenance.text).toContain("level=ERROR")
  })

  test("plane defaults to local — the read is for repairing this instance", () => {
    const source = fixtureSource([fixtureLine()])
    expect(read({}, source).text).toBe(read({ plane: "local" }, source).text)
    expect(read({}, source).plane).toBe("local")
  })

  test("the untrusted frame rides the LOCAL block and is absent from maintenance", () => {
    const source = fixtureSource([fixtureLine()])
    expect(LogRead.SPEAKS_FOR_OTHERS.text).toBe(true)
    expect(read({}, source).text.startsWith(`[${LogTool.FOREIGN_LABEL}`)).toBe(true)
    expect(read({ plane: "maintenance" }, source).text.startsWith("[")).toBe(false)
  })
})


describe("there is exactly one renderer of a log line", () => {
  test("the response carries text and nothing structured to re-render from", () => {
    const declared = Object.keys((LogReadResult as unknown as { fields: Record<string, unknown> }).fields)
    expect(declared.sort()).toEqual(["lines", "plane", "scanned", "text", "truncated"])
  })

  test("the rendered text IS formatLines' output, byte for byte", () => {
    const source = fixtureSource([fixtureLine(), otherLine()])
    const scanned = LogRead.scan({ directory: source.directory, name: source.name, limit: 40, plane: "local" })
    expect(read({}, source).text).toBe(LogTool.formatLines(scanned.lines, "local"))
    expect(scanned.lines.length).toBe(2)
  })

  test("every value on the wire is a scalar — nothing a client could project itself", () => {
    const source = fixtureSource([fixtureLine()])
    for (const value of Object.values(read({}, source))) expect(["string", "number", "boolean"]).toContain(typeof value)
  })
})


describe("filters and empty states", () => {
  test("subsystem and level narrow the same walk", () => {
    const source = fixtureSource([fixtureLine(), otherLine()])
    expect(read({}, source).lines).toBe(2)
    expect(read({ subsystem: "worktree" }, source).lines).toBe(1)
    expect(read({ subsystem: "log" }, source).lines).toBe(1)
    expect(read({ level: "error" }, source).lines).toBe(1)
    expect(read({ match: "zzsentineldirzz" }, source).lines).toBe(1)
    expect(read({ key: "worktree." }, source).lines).toBe(1)
  })

  test("an absent log is scanned:0, a filtered-out log is not — two different facts", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-logread-empty-"))
    const absent = read({}, { directory: empty, name: "novaclaw", now: () => Date.now() })
    expect(absent.lines).toBe(0)
    expect(absent.scanned).toBe(0)
    expect(absent.text).toBe("")

    const source = fixtureSource([fixtureLine()])
    const filtered = read({ match: "nothing-matches-this" }, source)
    expect(filtered.lines).toBe(0)
    expect(filtered.scanned).toBeGreaterThan(0)
  })

  test("an unreadable segment is an answer, not a throw", () => {
    const source = fixtureSource([fixtureLine()])
    fs.writeFileSync(path.join(source.directory, "novaclaw-20260101T000000000Z.log.gz"), "not gzip at all")
    const result = read({}, source)
    expect(result.lines).toBe(1)
    expect(result.text).toContain(SCOPE)
  })
})
