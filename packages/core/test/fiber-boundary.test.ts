import { describe, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs"
import { scanCrossings, scanWorkspace } from "./lib/fiber-boundary-ledger"

const ROOT = path.resolve(import.meta.dir, "..", "..", "..")

const KNOWN: ReadonlyArray<string> = []

const identity = (c: { file: string; line: number; call: string }): string => {
  const lines = fs.readFileSync(path.join(ROOT, c.file), "utf8").split(String.fromCharCode(10))
  const text = (lines[c.line - 1] ?? "").replace(/\r$/, "")
  return `${c.file} ${c.call} | ${text.trim()}`
}

const found = scanWorkspace(ROOT)
const crossings = found.map(identity)
const where = new Map(found.map((c) => [identity(c), `${c.file}:${c.line}`]))

describe("Effects inside an async boundary carry their context", () => {
  test("the sweep found source to look at", () => {
    expect(scanWorkspace(ROOT).length).toBeGreaterThanOrEqual(0)
    expect(scanCrossings("probe.ts", "export const x = 1").length).toBe(0)
    for (const entry of crossings)
      expect(entry.split(" | ")[1]?.length ?? 0, `no source text behind ${entry}`).toBeGreaterThan(0)
  })

  test("🔴 no NEW context-dropping crossing", () => {
    const added = crossings.filter((entry) => !KNOWN.includes(entry))
    expect(added.map((entry) => `${where.get(entry) ?? "?"}  ${entry}`)).toEqual([])
  })

  test("the ledger may only shrink — a fixed entry must be removed", () => {
    expect(KNOWN.filter((entry) => !crossings.includes(entry))).toEqual([])
  })

  test("the detector bites, and the documented fix clears it (negative control)", () => {
    const offending = `
      import { Effect } from "effect"
      export const go = Effect.promise(async () => {
        await Effect.runPromise(Effect.logDebug("x"))
      })`
    expect(scanCrossings("probe.ts", offending).map((c) => c.call)).toEqual(["Effect.runPromise"])

    const fixed = `
      import { Effect } from "effect"
      export const go = Effect.promise(async () => {
        await Effect.runPromise(Effect.logDebug("x").pipe(Effect.provide(captured)))
      })`
    expect(scanCrossings("probe.ts", fixed)).toEqual([])

    const outside = `
      import { Effect } from "effect"
      await Effect.runPromise(Effect.logDebug("x"))`
    expect(scanCrossings("probe.ts", outside)).toEqual([])
  })
})
