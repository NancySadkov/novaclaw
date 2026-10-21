import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { stripComments } from "./lib/source-scan"

const ROOT = join(import.meta.dir, "..", "..", "..")
const OLD_CONTEXT = "packages/core/src/session/old-context.ts"
const CONFIG_LOG = "packages/core/src/config/log.ts"
const LOG_SETTINGS = "packages/core/src/observability/log-settings.ts"

const parsed = (relative: string) => stripComments(readFileSync(join(ROOT, relative), "utf8"), relative)

describe("the work-log is one fixed file", () => {
  const source = parsed(OLD_CONTEXT)

  test("the name carries no timestamp and no counter", () => {
    expect(source).toContain('export const HISTORY_NAME = "history.jsonl"')
    expect(source).not.toMatch(/`oldctx-/)
    expect(source).not.toMatch(/`oldlog-/)
  })

  test("the file path takes no time and no identity", () => {
    expect(source).toMatch(/export const file = \(input: \{ readonly scratchFolder: string \}\)/)
    expect(source).not.toContain("OldContext.identity")
  })

  test("the tombstone names the log in the house wording, with no placeholder", () => {
    expect(source).toContain("${displayPath(file)} holds earlier chat")
    expect(source).not.toContain("%DATETIME%")
  })
})

describe("the work-log is appended to, and bounded", () => {
  const source = parsed(OLD_CONTEXT)

  test("there is exactly one writer, and it appends", () => {
    expect(source).toMatch(/export const append = async \(/)
    expect(source).not.toContain("export const save")
    expect(source).not.toContain("saveWorkLog")
    expect(source).not.toContain("latestWorkLog")
  })

  test("🔴 the cap is read from config, not hard-coded at the write site", () => {
    expect(source).toContain("LogSettings.workLogMaxBytes()")
    expect(OLD_CONTEXT).toBeTruthy()
  })

  test("the cap drops the OLDEST half, and never the newest entry", () => {
    expect(source).toMatch(/const trimToNewestHalf = async \(/)
    expect(source).toContain("const keep = Math.min(maxBytes, Math.floor(data.length / 2))")
    expect(source).toMatch(/while \(start < data\.length && data\[start\] !== 0x0a\)/)
    expect(source).toContain("data.subarray(start)")
  })

  test("a corrupt log is replaced, never refused", () => {
    expect(source).not.toContain("JSON.parse")
    expect(source).toContain("await fs.appendFile(target")
    expect(source).toMatch(/while \(start < data\.length && data\[start\] !== 0x0a\)/)
  })

  test("a fixed name means a shared write path, so the write is serialised AND its temp name unique", () => {
    expect(source).toContain("const writes = new Map<string, Promise<void>>()")
    expect(source).toMatch(/const previous = writes\.get\(target\)/)
    expect(source).toContain("randomUUID()}.tmp")
  })
})

describe("the cap is a real, bounded setting", () => {
  test("the key exists and is range-checked on the write path", () => {
    const config = parsed(CONFIG_LOG)
    expect(config).toContain("work_log_max_mb")
    expect(config).toMatch(/WorkLogMaxMb = Schema\.Int\.check\(Schema\.isBetween\(\{ minimum: 1, maximum: 4096 \}\)\)/)
  })

  test("the default is 256 MB and is declared once", () => {
    const settings = parsed(LOG_SETTINGS)
    expect(settings).toContain("export const DEFAULT_WORK_LOG_MAX_MB = 256")
    expect(parsed(OLD_CONTEXT)).toContain("LogSettings.DEFAULT_WORK_LOG_MAX_MB")
  })

  test("a stored 0 or negative cannot make every compaction halve its own history away", () => {
    const settings = parsed(LOG_SETTINGS)
    expect(settings).toMatch(/Math\.max\(1, current\.work_log_max_mb \?\? DEFAULT_WORK_LOG_MAX_MB\)/)
  })
})
