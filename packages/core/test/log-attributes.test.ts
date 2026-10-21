import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { ATTRIBUTE_CLASSES, type AttributeClass, EVENTS, type EventKey } from "@novaclaw/schema/log-events"
import {
  type AttributeSite,
  countAttributes,
  type LedgerEntry,
  ledgerFaults,
  scanAttributeSource,
  scanPackageAttributes,
  valueShape,
} from "./lib/log-event-ledger"


const ROOT = path.resolve(import.meta.dir, "..", "..", "..")
const SITES = scanPackageAttributes(ROOT)

const classOf = (site: AttributeSite): AttributeClass | undefined =>
  (EVENTS as Readonly<Record<string, { attributes: Readonly<Record<string, AttributeClass>> } | undefined>>)[site.key]
    ?.attributes?.[site.name]

const FAULT_SITES = SITES.filter((site) => classOf(site) === "fault")

const LEDGER_PATH = path.join(ROOT, "packages/core/test/fixtures/unnormalized-fault-sites.json")
const LEDGER: readonly LedgerEntry[] = fs.existsSync(LEDGER_PATH)
  ? JSON.parse(fs.readFileSync(LEDGER_PATH, "utf8"))
  : []

describe("the sweep reached something", () => {
  test("the scanner walked the real call sites, not an empty set", () => {
    expect(SITES.length).toBeGreaterThan(300)
    expect(FAULT_SITES.length).toBeGreaterThan(50)
    expect(new Set(SITES.map((site) => site.file)).size).toBeGreaterThan(20)
  })

  test("every attribute a call site sets is DECLARED on that event", () => {
    const undeclared = SITES.filter((site) => classOf(site) === undefined).map(
      (site) => `${site.file} :: ${site.key} sets "${site.name}", which the declaration does not carry`,
    )
    expect(undeclared).toEqual([])
  })
})

describe("seam 1 — a fault has ONE normalization", () => {
  const unnormalized = (sites: readonly AttributeSite[]) =>
    countAttributes(sites.filter((site) => !/^Log\.fault\(/.test(site.expression)))

  test("the ledger only shrinks, in both directions", () => {
    const faults = ledgerFaults(unnormalized(FAULT_SITES), LEDGER)
    expect(faults.unlisted).toEqual([])
    expect(faults.stale).toEqual([])
  })

  test("zero debt means no allowance file, not an empty ledger", () => {
    const remaining = unnormalized(FAULT_SITES)
    expect(fs.existsSync(LEDGER_PATH)).toBe(remaining.length > 0)
    if (remaining.length === 0) expect(LEDGER).toEqual([])
  })

  test("the shape key is stable under a rename and reacts to a change of NORMALIZATION", () => {
    expect(valueShape("String(cause)")).toBe("String(…)")
    expect(valueShape("String(err)")).toBe("String(…)")
    expect(valueShape("Cause.pretty(cause)")).toBe("Cause.pretty(…)")
    expect(valueShape("String(cause)")).not.toBe(valueShape("Cause.pretty(cause)"))
    expect(valueShape("error.message")).toBe("error.message")
    expect(valueShape("result.stderr")).toBe("result.stderr")
  })

  test("the scan bites on a fresh un-normalized fault, and not on a normalized one (negative control)", () => {
    const raw = scanAttributeSource(
      "packages/example/src/example.ts",
      'Log.event("snapshot.capture.failed", { "snapshot.cause": String(error) })',
    )
    expect(countAttributes(raw.filter((site) => !/^Log\.fault\(/.test(site.expression)))).toEqual([
      {
        name: "packages/example/src/example.ts :: snapshot.capture.failed.snapshot.cause = String(…)",
        count: 1,
      },
    ])
    const normalized = scanAttributeSource(
      "packages/example/src/example.ts",
      'Log.event("snapshot.capture.failed", { "snapshot.cause": Log.fault(error) })',
    )
    expect(countAttributes(normalized.filter((site) => !/^Log\.fault\(/.test(site.expression)))).toEqual([])
    expect(
      ledgerFaults(countAttributes(raw.filter((site) => !/^Log\.fault\(/.test(site.expression))), LEDGER).unlisted,
    ).not.toEqual([])
  })

  test("a doc comment describing the bad shape is not a call site (negative control)", () => {
    expect(
      scanAttributeSource(
        "packages/example/src/example.ts",
        '/** Before 1h this read `{ "x.cause": String(error) }`. JSON.stringify(list) too. */',
      ),
    ).toEqual([])
  })
})

describe("seam 2 — a list is a list, and the encoding is not the call site's to choose", () => {
  test("🔴 no attribute value hand-encodes with JSON.stringify, anywhere", () => {
    const offenders = SITES.filter((site) => site.expression.includes("JSON.stringify")).map(
      (site) =>
        `${site.file} :: ${site.key}.${site.name} hand-encodes with JSON.stringify. ` +
        `Declare it class "list" in schema/log-events.ts and pass the array — encodeList owns the encoding, and it is bounded.`,
    )
    expect(offenders).toEqual([])
  })

  test("the JSON.stringify check bites (negative control)", () => {
    const offending = scanAttributeSource(
      "packages/example/src/example.ts",
      'Log.event("pty.session.create", { "pty.arguments": JSON.stringify(args) })',
    )
    expect(offending.filter((site) => site.expression.includes("JSON.stringify"))).toHaveLength(1)
    const clean = scanAttributeSource(
      "packages/example/src/example.ts",
      'Log.event("pty.session.create", { "pty.arguments": args })',
    )
    expect(clean.filter((site) => site.expression.includes("JSON.stringify"))).toHaveLength(0)
  })

  test("the list class exists, is local-only, and is actually USED", () => {
    expect(ATTRIBUTE_CLASSES.list.content).toBe("user")
    const declared = Object.entries(EVENTS).flatMap(([key, declaration]) =>
      Object.entries(declaration.attributes)
        .filter(([, cls]) => cls === "list")
        .map(([name]) => `${key}.${name}`),
    )
    expect(declared.length).toBeGreaterThanOrEqual(10)
    const fed = new Set(SITES.filter((site) => classOf(site) === "list").map((site) => `${site.key}.${site.name}`))
    const unfed = declared.filter((entry) => !fed.has(entry))
    expect(unfed).toEqual([])
  })
})

describe("the parser sees what it must", () => {
  test("multiline calls, quoted and bare names, and nothing from a shorthand", () => {
    const sites = scanAttributeSource(
      "packages/example/src/example.ts",
      `
        Log.event(
          "filesystem.watcher.resubscribe.stale",
          {
            directory,
            "filesystem.ignore.attempted": item.ignore,
            "filesystem.watched": current !== undefined,
          },
        )
      `,
    )
    expect(sites.map((site) => site.name)).toEqual(["filesystem.ignore.attempted", "filesystem.watched"])
    expect(sites[0]?.key).toBe("filesystem.watcher.resubscribe.stale")
    expect(sites[1]?.expression).toBe("current !== undefined")
  })

  test("a dynamic key is not scanned, and a non-object second argument is not either", () => {
    expect(scanAttributeSource("packages/example/src/example.ts", "Log.event(key, { a: b })")).toEqual([])
    expect(scanAttributeSource("packages/example/src/example.ts", 'Log.event("mcp.server.spawn", attrs)')).toEqual([])
  })
})

const _pin: EventKey = "filesystem.watcher.resubscribe.stale"
void _pin
