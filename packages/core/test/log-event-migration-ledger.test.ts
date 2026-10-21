import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { countSites, ledgerFaults, type LedgerEntry, scanLogSource, scanPackageSources } from "./lib/log-event-ledger"

const ROOT = path.resolve(import.meta.dir, "..", "..", "..")
const SITES = scanPackageSources(ROOT)
const UNKEYED = countSites(SITES, "unkeyed")
const UNKEYED_SITES = SITES.filter((site) => site.kind === "unkeyed")
const KEYED = countSites(SITES, "keyed")

const NO_ALLOWANCE: readonly LedgerEntry[] = []

describe("the log-event migration ledger", () => {
  test("walks the real production source boundary", () => {
    expect(SITES.length).toBeGreaterThan(200)
    expect(KEYED.length).toBeGreaterThan(0)
    expect(SITES.length).toBe([...UNKEYED, ...KEYED].reduce((total, entry) => total + entry.count, 0))
  })

  test("🔴 there is no direct Effect.log* call in the shipping source, at all", () => {
    const faults = ledgerFaults(UNKEYED, NO_ALLOWANCE)
    expect(faults.unlisted).toEqual([])
    expect(faults.stale).toEqual([])
    expect(UNKEYED_SITES).toEqual([])
  })

  test("the parser sees multiline calls, ignores prose, and distinguishes keyed calls", () => {
    const synthetic = scanLogSource(
      "packages/example/src/example.ts",
      `
        // Effect.logError("comment only")
        Effect.logInfo(
          "wrapped message",
          { count: 1 },
        )
        Log.event("example.worker.start", { count: 1 })
      `,
    )
    expect(synthetic).toEqual([
      {
        kind: "unkeyed",
        name: 'packages/example/src/example.ts :: Effect.logInfo("wrapped message")',
        reserved: false,
      },
      {
        kind: "keyed",
        name: 'packages/example/src/example.ts :: Log.event("example.worker.start")',
        reserved: false,
      },
    ])
  })

  test("both directions bite (negative control)", () => {
    const allowed = [{ name: 'packages/example/src/example.ts :: Effect.logInfo("old")', count: 1 }]
    expect(ledgerFaults(allowed, allowed)).toEqual({ unlisted: [], stale: [] })

    expect(
      ledgerFaults(
        [...allowed, { name: 'packages/example/src/example.ts :: Effect.logWarning("new")', count: 1 }],
        allowed,
      ).unlisted,
    ).toEqual(['packages/example/src/example.ts :: Effect.logWarning("new") (+1 unledgered)'])

    expect(ledgerFaults([], allowed).stale).toEqual([
      'packages/example/src/example.ts :: Effect.logInfo("old") (-1; drop or decrement the ledger entry)',
    ])

    expect(ledgerFaults([{ ...allowed[0]!, count: 2 }], allowed).unlisted).toEqual([
      'packages/example/src/example.ts :: Effect.logInfo("old") (+1 unledgered)',
    ])
  })
})

describe("the reserved-name collisions inside the remaining calls", () => {
  const collisions = UNKEYED_SITES.filter((site) => site.reserved)

  test("the count may FALL but never rise", () => {
    expect(collisions.length).toBeLessThanOrEqual(0)
  })

  test("a doc comment mentioning `cause` is not a call site (negative control)", () => {
    expect(
      scanLogSource("packages/example/src/example.ts", '/** `Effect.logInfo("a", cause)` emits message TWICE. */'),
    ).toEqual([])
  })

  test("both collision shapes are detected, and a clean call is not (negative control)", () => {
    const shapes = scanLogSource(
      "packages/example/src/example.ts",
      [
        'Effect.logWarning("attribute named cause", { cause })',
        'Effect.logError("second positional part", cause)',
        'Effect.logInfo("clean", { count: 1, sessionID: id })',
      ].join("\n"),
    )
    expect(shapes.map((site) => site.reserved)).toEqual([true, true, false])
  })

  test("a keyed call with a subsystem-scoped cause is NOT a collision", () => {
    const keyed = scanLogSource(
      "packages/example/src/example.ts",
      'Log.event("snapshot.capture.failed", { "snapshot.cause": String(error) })',
    )
    expect(keyed.map((site) => site.reserved)).toEqual([false])
  })
})
