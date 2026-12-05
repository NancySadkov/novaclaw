import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { stripComments } from "./lib/source-scan"

const ROOT = join(import.meta.dir, "..", "..", "..")
const STEERING = "packages/core/src/session/steering.ts"
const SKIP = new Set([
  "node_modules",
  "dist",
  "out",
  "build",
  "coverage",
  "gen",
  ".git",
  ".ts-dist",
  ".turbo",
  ".vite",
  "playwright-report",
  "test-results",
])

const KNOWN_BYPASSES: [path: string, reason: string][] = [
  [
    "packages/core/src/work-project/store.ts",
    "an `automated` admit with a caller-minted idempotency id. The seam accepts a caller id, so this is a mechanical fold that has not been made yet.",
  ],
]

const sourceFiles = (): string[] => {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) found.push(full)
    }
  }
  for (const pkg of ["core", "novaclaw", "app", "desktop", "server", "script"]) {
    const src = join(ROOT, "packages", pkg, "src")
    try {
      walk(src)
    } catch {
      /* a package without src is not a failure */
    }
  }
  return found
}

const callers = (): string[] =>
  sourceFiles()
    .map((path) => ({
      path: relative(ROOT, path).replaceAll("\\", "/"),
      parsed: stripComments(readFileSync(path, "utf8"), path),
    }))
    .filter((entry) => /SessionInput\.(?:steer|automated)\(/.test(entry.parsed))
    .map((entry) => entry.path)
    .sort()

describe("the steering seam is the only way to admit a harness interjection", () => {
  const actual = callers()

  test("no unlisted file calls the primitive directly", () => {
    const known = KNOWN_BYPASSES.map(([path]) => path)
    const unlisted = actual.filter((path) => !known.includes(path))
    expect(
      unlisted,
      unlisted.length
        ? "These admit a harness interjection WITHOUT the mode gate in session/steering.ts, so they can\n" +
            "  wake a chat LLM — which has no exit tool and therefore cannot stop.\n" +
            "  Fix: import { Steering } and call Steering.inject(db, events, { sessionID, reason, text }).\n" +
            `  Offenders:\n${unlisted.map((p) => `    ${p}`).join("\n")}`
        : "",
    ).toEqual([])
  })

  test("the seam itself is not a bypass", () => {
    expect(actual, "the seam module must not appear as a bypass").not.toContain(STEERING)
  })

  test("🔴 the bypass ledger only shrinks — a migrated site must leave the list", () => {
    const settled = KNOWN_BYPASSES.filter(([path]) => !actual.includes(path)).map(([path]) => path)
    expect(
      settled,
      settled.length
        ? `These no longer call the primitive, so the ledger entry is stale — remove it:\n${settled
            .map((p) => `    ${p}`)
            .join("\n")}`
        : "",
    ).toEqual([])
  })

  test("every bypass has a stated reason, because an unexplained entry is an exemption", () => {
    for (const [path, reason] of KNOWN_BYPASSES) {
      expect(reason.length, `${path} must say why it is still on the old path`).toBeGreaterThan(40)
    }
  })

  test("the detector still finds the seam's own callers — a guard that finds nothing is off", () => {
    expect(actual.length, "the scan found no primitive callers at all — it is broken").toBeGreaterThan(0)
    expect(actual.length, "ledger and scan disagree on the population").toBe(KNOWN_BYPASSES.length)
  })
})

describe("the interjection vocabulary is closed", () => {
  const steering = stripComments(readFileSync(join(ROOT, STEERING), "utf8"), STEERING)

  test("a reason is a member of one union, not a free string", () => {
    expect(steering).toMatch(/export type Interjection =\n/)
    expect(steering).toMatch(/\| "restart"/)
  })

  test("every call site passes a reason from that union", () => {
    const start = steering.indexOf("export type Interjection =")
    expect(start, "the union must be declared in the seam module").toBeGreaterThan(-1)
    const end = steering.indexOf(";", start)
    const union = steering.slice(start, end)
    const members = new Set([...union.matchAll(/\| "([a-z-]+)"/g)].map((match) => match[1]!))
    expect(members.size, "the union must not be empty — a scan that reads nothing proves nothing").toBeGreaterThan(5)

    const used = new Set<string>()
    for (const path of sourceFiles()) {
      const raw = readFileSync(path, "utf8")
      if (!raw.includes("Steering.inject")) continue
      const parsed = stripComments(raw, path)
      for (const call of parsed.matchAll(/Steering\.inject\([\s\S]{0,400}?\}\)/g)) {
        for (const match of call[0].matchAll(/reason: "([a-z-]+)"/g)) used.add(match[1]!)
      }
    }
    expect([...used].sort(), "the call sites that still interject directly; every other harness message is a listed nudge").toEqual([
      "nudge",
      "queued-work",
      "reaction",
      "standing-reply",
    ])
    const unknown = [...used].filter((reason) => !members.has(reason))
    expect(
      unknown,
      unknown.length
        ? `These reasons are not in the Interjection union, so the audit cannot see them:\n${unknown
            .map((r) => `    ${r}`)
            .join("\n")}`
        : "",
    ).toEqual([])
  })

  test("the gate is INSIDE the module, not beside it", () => {
    expect(steering).toMatch(/resolveSessionMode\(db, injection\.sessionID\)/)
    expect(steering).toMatch(/if \(mode !== "agent"\)/)
  })

  test("a refusal is loud — a silently dropped interjection is a mystery", () => {
    const events = stripComments(
      readFileSync(join(ROOT, "packages/schema/src/log-events.ts"), "utf8"),
      "log-events.ts",
    )
    const block = /"session\.steering\.refused":\s*\{[\s\S]*?level: "(\w+)"[\s\S]*?content: "(\w+)"/.exec(events)
    expect(block?.[1], "a refused interjection must declare a level").toBe("warn")
    expect(block?.[2], "an event carrying a session id is `correlated`, which is what the guard derives").toBe("correlated")
  })
})
