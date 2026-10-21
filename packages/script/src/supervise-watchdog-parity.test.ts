import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  BACKOFF_RESET_ALIVE_MS,
  FAST_CRASH_GIVEUP,
  FAST_CRASH_MS,
  HISTORY_RESET_ALIVE_MS,
  RESTART_BACKOFF_CAP_MS,
  RESTART_BACKOFF_START_MS,
} from "./supervise"


const WATCHDOG = join(import.meta.dir, "..", "..", "watchdog", "src", "main.rs")

const code = (): string => {
  const raw = readFileSync(WATCHDOG, "utf8")
  expect(raw, "the watchdog source must be readable from here — a moved file must fail LOUDLY").toContain(
    "const BACKOFF_MS",
  )
  expect(raw).not.toContain("/*")
  return raw
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n")
}

const constant = (source: string, name: string): number => {
  const at = source.indexOf(`const ${name}`)
  expect(at, `${name} must exist in the watchdog's CODE, not only in its comments`).toBeGreaterThan(-1)
  const eq = source.indexOf("=", at)
  const end = source.indexOf(";", eq)
  const value = Number(source.slice(eq + 1, end).replaceAll("_", "").trim())
  expect(Number.isFinite(value), `${name} did not parse as a number`).toBe(true)
  return value
}

const ladder = (source: string, name: string): readonly number[] => {
  const at = source.indexOf(`const ${name}`)
  expect(at, `${name} must exist in the watchdog's CODE`).toBeGreaterThan(-1)
  const open = source.indexOf("[", source.indexOf("=", at))
  const close = source.indexOf("]", open)
  const values = source
    .slice(open + 1, close)
    .split(",")
    .map((part) => Number(part.replaceAll("_", "").trim()))
  expect(values.length, `${name} parsed as an empty ladder — the extraction is broken, not the policy`).toBeGreaterThan(1)
  for (const value of values) expect(Number.isFinite(value)).toBe(true)
  return values
}

describe("the Rust watchdog and the TypeScript supervisor agree on the numbers they share", () => {
  test("the first retry is as prompt in both", () => {
    expect(ladder(code(), "BACKOFF_MS")[0]).toBe(RESTART_BACKOFF_START_MS)
  })

  test("and both stop backing off at the same ceiling", () => {
    const rungs = ladder(code(), "BACKOFF_MS")
    expect(rungs.at(-1)).toBe(RESTART_BACKOFF_CAP_MS)
  })

  test("and on how long a start must survive to count as healthy", () => {
    expect(constant(code(), "HEALTHY_AFTER_MS")).toBe(BACKOFF_RESET_ALIVE_MS)
  })

  test("and on the LONGER window a start must survive to have its fault history forgiven", () => {
    expect(code()).not.toContain("HISTORY_RESET_ALIVE_MS")
    expect(HISTORY_RESET_ALIVE_MS).toBeGreaterThan(BACKOFF_RESET_ALIVE_MS)
    expect(HISTORY_RESET_ALIVE_MS).toBeGreaterThan(FAST_CRASH_MS)
  })

  test("the ladder doubles from the floor to the ceiling without a gap or a step backwards", () => {
    const rungs = ladder(code(), "BACKOFF_MS")
    for (let i = 1; i < rungs.length; i++) {
      const previous = rungs[i - 1]!
      expect(rungs[i]!).toBeGreaterThan(previous)
      expect(rungs[i]!).toBe(Math.min(previous * 2, RESTART_BACKOFF_CAP_MS))
    }
  })

  test("only the in-process supervisor gives up; the watchdog caps the rate and keeps trying", () => {
    expect(FAST_CRASH_GIVEUP).toBeGreaterThan(0)
    const source = code()
    expect(source).not.toContain("GIVEUP")
    expect(source).not.toContain("GIVE_UP")
  })
})
