import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import {
  EFFECTIVE_CONFIG_DEFAULTS,
  resolveConfig,
  SESSION_CONFIG_FIELD_KEYS,
  SESSION_CONFIG_FIELDS,
  stanceOf,
} from "@novaclaw/core/session/config-resolve"
import { stripComments } from "./lib/source-scan"


const SRC = path.resolve(import.meta.dir, "..", "src")

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return walk(full)
    if (!entry.name.endsWith(".ts") || entry.name.includes(".test.")) return []
    return [full]
  })

const keysOf = <T extends object>(value: T) => Object.keys(value).sort()

describe("a default can be read off the descriptor", () => {
  test("every field declares a fallback", () => {
    const missing = SESSION_CONFIG_FIELD_KEYS.filter((key) => SESSION_CONFIG_FIELDS[key].fallback === undefined)
    expect(missing.map(String)).toEqual([])
  })

  test("EFFECTIVE_CONFIG_DEFAULTS is exactly the `base` fallbacks — same keys, same values", () => {
    const base = SESSION_CONFIG_FIELD_KEYS.filter((key) => SESSION_CONFIG_FIELDS[key].fallback.kind === "base")
    expect(
      keysOf(EFFECTIVE_CONFIG_DEFAULTS),
      "the shipped defaults and the descriptor's `base` fallbacks name different fields — one of them is a second list",
    ).toEqual(base.map(String).sort())
    const disagreed = base.filter((key) => {
      const fallback = SESSION_CONFIG_FIELDS[key].fallback
      return !Object.is(EFFECTIVE_CONFIG_DEFAULTS[key], (fallback as { readonly value: unknown }).value)
    })
    expect(disagreed.map(String), "a shipped default differs from the value its descriptor declares").toEqual([])
  })

  test("🔴 a `stance` field is ABSENT from the resolved config, not defaulted into it", () => {
    const resolved = resolveConfig(EFFECTIVE_CONFIG_DEFAULTS, [])
    const leaked = SESSION_CONFIG_FIELD_KEYS.filter(
      (key) => SESSION_CONFIG_FIELDS[key].fallback.kind === "stance" && resolved[key] !== undefined,
    )
    expect(leaked.map(String)).toEqual([])
  })

  test("`stanceOf` applies the declared value, and an explicit stance always wins", () => {
    expect(stanceOf("safeMode", undefined)).toBe(false)
    expect(stanceOf("thinkingBudget", undefined)).toBe(true)
    expect(stanceOf("thinkingBudget", false)).toBe(false)
    expect(stanceOf("safeMode", true)).toBe(true)
  })

  test("`stanceOf` REFUSES a field whose answer lives elsewhere", () => {
    expect(() => stanceOf("quality", undefined)).toThrow(/officer/)
    expect(() => stanceOf("model", undefined)).toThrow(/derived/)
  })

  test("a settings fallback names its block, a derived one names its resolver", () => {
    const empty = SESSION_CONFIG_FIELD_KEYS.filter((key) => {
      const fallback = SESSION_CONFIG_FIELDS[key].fallback
      if (fallback.kind === "instance" || fallback.kind === "officer") return fallback.block.trim().length === 0
      if (fallback.kind === "derived") return fallback.by.trim().length === 0
      return false
    })
    expect(empty.map(String)).toEqual([])
  })

  test("no reader spells a stance fallback by hand any more", () => {
    const stances = SESSION_CONFIG_FIELD_KEYS.filter((key) => SESSION_CONFIG_FIELDS[key].fallback.kind === "stance")
    const offenders: string[] = []
    for (const file of walk(SRC)) {
      if (file.endsWith(path.join("session", "config-resolve.ts"))) continue
      if (file.endsWith("agent-jail.ts") || file.endsWith("host-exec.ts")) continue
      const source = stripComments(fs.readFileSync(file, "utf8"))
      for (const key of stances) {
        const hand = new RegExp(`\\.${String(key)}\\s*(\\?\\?\\s*(true|false)|===\\s*true|!==\\s*false)`)
        if (hand.test(source)) offenders.push(`${path.relative(SRC, file).replaceAll("\\", "/")}: ${String(key)}`)
      }
    }
    expect({
      offenders,
      fix: "call stanceOf(key, value) — the descriptor holds the fallback",
    }).toEqual({ offenders: [], fix: expect.any(String) })
  })
})
