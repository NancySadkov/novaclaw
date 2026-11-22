import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import * as ts from "typescript"


const SPEC_PATH = path.resolve(import.meta.dir, "../../openapi.json")

const API_PREFIX = "/api/"

const METHODS = ["get", "post", "put", "delete", "patch"] as const

type Document = { paths: Record<string, Record<string, unknown>> }

export const LEGACY_PATHS: readonly string[] = [
  "/adhoc/session/{sessionID}",
  "/adhoc/session/{sessionID}/{name}",
  "/adhoc/session/{sessionID}/{name}/promote",
  "/agent",
  "/app",
  "/auth/{providerID}",
  "/command",
  "/config",
  "/experimental/control-plane/move-session",
  "/experimental/worktree",
  "/file",
  "/file/content",
  "/file/mkdir",
  "/file/rename",
  "/file/status",
  "/file/trash",
  "/file/trash/restore",
  "/find",
  "/find/file",
  "/global/config",
  "/global/discovery",
  "/global/dispose",
  "/global/event",
  "/global/health",
  "/global/resources",
  "/instance/dispose",
  "/log",
  "/mcp",
  "/mcp/{name}/auth",
  "/mcp/{name}/auth/authenticate",
  "/mcp/{name}/auth/callback",
  "/mcp/{name}/connect",
  "/mcp/{name}/disconnect",
  "/path",
  "/provider",
  "/provider/presets",
  "/provider/{providerID}/probe",
  "/registry/row/delete",
  "/registry/row/insert",
  "/registry/row/update",
  "/registry/rows",
  "/registry/tables",
  "/scheduler/snapshot",
  "/shell/offline",
  "/shell/status",
  "/sync/history",
  "/sync/replay",
  "/sync/steal",
  // /vcs — GONE 2026-09-03. The family moved to `/api/vcs*` (protocol `groups/vcs.ts`, served by
  // `novaclaw/…/handlers/vcs.ts`), which is the last row of the event-stream shrink's ledger.
]

const LEGACY_OPERATION_COUNT = 56

const PINNED = new Set(LEGACY_PATHS)

export const isLegacyPath = (route: string): boolean => !route.startsWith(API_PREFIX)

export function unpinnedLegacyPaths(routes: readonly string[], pinned: ReadonlySet<string>): string[] {
  return routes.filter((route) => isLegacyPath(route) && !pinned.has(route)).sort()
}

export function stalePins(routes: readonly string[], pinned: readonly string[]): string[] {
  const declared = new Set(routes)
  const seen = new Set<string>()
  const stale: string[] = []
  for (const route of pinned) {
    if (seen.has(route)) {
      stale.push(`${route} (pinned twice — delete the duplicate ledger line)`)
      continue
    }
    seen.add(route)
    if (!declared.has(route))
      stale.push(`${route} (the spec no longer declares it — DELETE the ledger line; the pin only shrinks)`)
    else if (!isLegacyPath(route))
      stale.push(`${route} (now lives under /api/* — DELETE the ledger line; it is contract, not legacy)`)
  }
  return stale
}

export function legacyOperations(document: Document): string[] {
  const operations: string[] = []
  for (const [route, item] of Object.entries(document.paths)) {
    if (!isLegacyPath(route)) continue
    for (const method of METHODS) if (item[method]) operations.push(`${method.toUpperCase()} ${route}`)
  }
  return operations.sort()
}

const RAW = fs.existsSync(SPEC_PATH) ? fs.readFileSync(SPEC_PATH, "utf8") : ""
const DOCUMENT = RAW.length > 0 ? (JSON.parse(RAW) as Document) : ({ paths: {} } as Document)
const ALL_PATHS = Object.keys(DOCUMENT.paths)
const API_PATHS = ALL_PATHS.filter((route) => !isLegacyPath(route))
const SPEC_LEGACY_PATHS = ALL_PATHS.filter(isLegacyPath)

const REMEDY = [
  "Declare the route in packages/protocol/src/groups/*.ts under /api/* — that is the ONE contract",
  "(todo.md ruling 11), and the /api/* half is free to grow. Only if it genuinely cannot live there:",
  "add the path to LEGACY_PATHS in this file, and expect to justify growing a set that is supposed",
  "to shrink. Then re-run:  bun run --cwd packages/sdk/js regen",
].join("\n  ")

describe("the sweep", () => {
  test("actually has a spec to look at", () => {
    expect(fs.existsSync(SPEC_PATH), `${SPEC_PATH} is gone — repoint the sweep`).toBe(true)
    expect(RAW.length, "the committed spec is empty or unreadable").toBeGreaterThan(100_000)
    expect(typeof DOCUMENT.paths, "the parsed spec has no `paths` object").toBe("object")
    expect(ALL_PATHS.length).toBeGreaterThan(120)
    expect(ALL_PATHS.length).toBeLessThan(400)
  })

  test("both halves are non-trivial — neither the contract nor the legacy set is silently empty", () => {
    expect(API_PATHS.length, "no /api/* paths found — has API_PREFIX drifted?").toBeGreaterThan(50)
    expect(SPEC_LEGACY_PATHS.length, "no legacy paths found — has API_PREFIX drifted?").toBeGreaterThan(40)
    expect(API_PATHS.length + SPEC_LEGACY_PATHS.length).toBe(ALL_PATHS.length)
  })

  test("the ledger itself is a real list, with no duplicate lines", () => {
    expect(LEGACY_PATHS.length).toBeGreaterThan(40)
    expect(new Set(LEGACY_PATHS).size, "LEGACY_PATHS contains a duplicate path").toBe(LEGACY_PATHS.length)
  })

  test("the operation counter sees every method the spec actually uses", () => {
    const emitted = new Set(Object.values(DOCUMENT.paths).flatMap((item) => Object.keys(item)))
    const unknown = [...emitted].filter((method) => !(METHODS as readonly string[]).includes(method)).sort()
    expect(unknown, "the spec emits a method METHODS does not count — add it").toEqual([])
    expect(legacyOperations(DOCUMENT).length).toBeGreaterThan(50)
  })
})

describe("every legacy path is on the ledger, and the ledger can only shrink", () => {
  test("a new route outside /api/* fails HERE, not in a review", () => {
    const unpinned = unpinnedLegacyPaths(ALL_PATHS, PINNED)
    expect(
      unpinned,
      [
        "A path outside /api/* is declared that the legacy ledger does not pin:",
        `  ${unpinned.join("\n  ") || "(none)"}`,
        "",
        `  ${REMEDY}`,
      ].join("\n"),
    ).toEqual([])
  })

  test("the ledger can only SHRINK — a vanished path must be DELETED from it", () => {
    const stale = stalePins(ALL_PATHS, LEGACY_PATHS)
    expect(
      stale,
      [
        "The legacy ledger pins paths the spec no longer justifies. Un-pinning is MANDATORY:",
        `  ${stale.join("\n  ")}`,
        "",
        "  Delete those lines from LEGACY_PATHS in this file, fix the per-family count comment,",
        "  and lower the measured totals in the pin below. A ledger that keeps dead entries stops",
        "  being a measurement of the real surface.",
      ].join("\n"),
    ).toEqual([])
  })

  test("the ledger is exactly today's measured legacy surface", () => {
    expect(LEGACY_PATHS.length, "the ledger's own length moved — recount and update this pin").toBe(48)
    expect(
      SPEC_LEGACY_PATHS.length,
      "the spec's legacy path count moved — reconcile LEGACY_PATHS and update this pin",
    ).toBe(48)
    expect(
      legacyOperations(DOCUMENT).length,
      [
        "The legacy OPERATION count moved without the path set moving — i.e. a method was added to",
        "(or removed from) a path that is already pinned. A new method on a pinned path is still a",
        "new legacy route.",
        "",
        `  ${REMEDY}`,
      ].join("\n"),
    ).toBe(LEGACY_OPERATION_COUNT)
  })
})

describe("the guard actually bites (negative control)", () => {
  test("a fabricated legacy path is reported, and an /api/* path never is", () => {
    const fabricated = "/totally-new-legacy-route"
    expect(unpinnedLegacyPaths([...LEGACY_PATHS, fabricated], PINNED)).toEqual([fabricated])
    expect(unpinnedLegacyPaths(["/api/totally-new-contract-route"], PINNED)).toEqual([])
    expect(unpinnedLegacyPaths(["/shell/status"], PINNED)).toEqual([])
    expect(unpinnedLegacyPaths(["/shell/status"], new Set())).toEqual(["/shell/status"])
  })

  test("the shrink half reports a pin the spec no longer declares", () => {
    expect(stalePins(["/agent"], ["/agent", "/deleted-yesterday"])).toEqual([
      "/deleted-yesterday (the spec no longer declares it — DELETE the ledger line; the pin only shrinks)",
    ])
    expect(stalePins(["/api/agent"], ["/api/agent"])).toEqual([
      "/api/agent (now lives under /api/* — DELETE the ledger line; it is contract, not legacy)",
    ])
    expect(stalePins(["/agent"], ["/agent", "/agent"])).toEqual([
      "/agent (pinned twice — delete the duplicate ledger line)",
    ])
    expect(stalePins(["/agent"], ["/agent"])).toEqual([])
  })

  test("the operation counter counts methods, not paths", () => {
    const fabricated: Document = {
      paths: {
        "/file": { get: {}, post: {} },
        "/api/session": { get: {}, delete: {} },
      },
    }
    expect(legacyOperations(fabricated)).toEqual(["GET /file", "POST /file"])
  })
})

export const INSTANCE_DECLARED_API_PATHS: readonly string[] = [
  "/api/capability",
  "/api/capability/{name}/retry",
  "/api/client-state/{scope}",
  "/api/client-state/{scope}/{key}",
  "/api/community/announcement",
  "/api/device",
  "/api/device/connect",
  "/api/device/connect-token",
  "/api/device/{deviceID}",
  "/api/community/announcements",
  "/api/community/ask",
  "/api/community/channel",
  "/api/community/channel/archived",
  "/api/community/channel/{name}",
  "/api/community/channel/{name}/history",
  "/api/community/channel/{name}/listed",
  "/api/community/channel/{name}/mute",
  "/api/community/channel/{name}/post",
  "/api/community/channel/{name}/sync",
  "/api/community/contact",
  "/api/community/contact/{networkID}",
  "/api/community/contact/{networkID}/block",
  "/api/community/direct",
  "/api/community/direct/{networkID}",
  "/api/community/direct/{networkID}/history",
  "/api/community/discover",
  "/api/community/dm",
  "/api/community/doorman",
  "/api/community/filter",
  "/api/community/identity",
  "/api/community/inbound",
  "/api/community/instances",
  "/api/community/instances/{networkID}/verify",
  "/api/community/listed",
  "/api/community/nearby",
  "/api/community/offer",
  "/api/community/offer/mine",
  "/api/community/offers",
  "/api/community/participation",
  "/api/community/peers",
  "/api/community/rotate",
  "/api/community/search",
  "/api/community/search-channels",
  "/api/community/succession",
  "/api/community/sync/ids",
  "/api/community/sync/messages",
  "/api/community/sync/summary",
  "/api/community/transport",
  "/api/diagnosis",
  "/api/stall-taxonomy",
  "/api/identity/backup",
  "/api/identity/restore",
  "/api/policy",
  "/api/plugin",
  "/api/usage",
]

const PROTOCOL_GROUPS = path.resolve(import.meta.dir, "../../../protocol/src/groups")

export function protocolDeclaredApiPaths(dir: string = PROTOCOL_GROUPS): Set<string> {
  const declared = new Set<string>()
  if (!fs.existsSync(dir)) return declared
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".ts")) continue
    const source = fs.readFileSync(path.join(dir, name), "utf8")
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, source)
    for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
      if (token !== ts.SyntaxKind.StringLiteral) continue
      const literal = scanner.getTokenText().slice(1, -1)
      if (literal.startsWith("/api/")) declared.add(literal.replace(/:([A-Za-z0-9_]+)/g, "{$1}"))
    }
  }
  return declared
}

const isProtocolDeclared = (route: string, declared: ReadonlySet<string>): boolean =>
  declared.has(route) || (route.endsWith("/*") && declared.has(route.slice(0, -1)))

describe("the second home — /api/* paths declared outside packages/protocol", () => {
  const declared = protocolDeclaredApiPaths()
  const listed = new Set(INSTANCE_DECLARED_API_PATHS)

  test("the protocol scan sees the contract — it is not an empty set that makes every path an escape", () => {
    expect(
      declared.size,
      "no /api literals found under packages/protocol/src/groups — repoint the scan",
    ).toBeGreaterThan(50)
    expect(isProtocolDeclared("/api/fs/read/*", declared)).toBe(true)
  })

  test("🔴 every /api/* path in the spec is declared in packages/protocol, or is on the list", () => {
    const unlisted = API_PATHS.filter((route) => !isProtocolDeclared(route, declared) && !listed.has(route)).sort()
    expect(
      unlisted,
      [
        "These /api/* paths are declared OUTSIDE packages/protocol and are not on INSTANCE_DECLARED_API_PATHS.",
        "The instance family is welded to server internals (todo.md ruling 11); a route added there under",
        "/api/* read as contract to the ledger above while growing the second home. Declare it in",
        "packages/protocol/src/groups/*.ts, or — only if it genuinely cannot live there — add it to the",
        "list and expect to justify growing a set that is supposed to shrink.",
      ].join("\n  "),
    ).toEqual([])
  })

  test("the list only SHRINKS — a path the spec dropped or protocol now declares must leave it", () => {
    const specPaths = new Set(API_PATHS)
    const stale = INSTANCE_DECLARED_API_PATHS.filter((route) => !specPaths.has(route)).map(
      (route) => `${route} (the spec no longer declares it — DELETE the line)`,
    )
    const promoted = INSTANCE_DECLARED_API_PATHS.filter((route) => isProtocolDeclared(route, declared)).map(
      (route) => `${route} (packages/protocol declares it now — DELETE the line; it is contract)`,
    )
    expect([...stale, ...promoted]).toEqual([])
    expect(new Set(INSTANCE_DECLARED_API_PATHS).size).toBe(INSTANCE_DECLARED_API_PATHS.length)
  })

  test("the scan bites (negative control)", () => {
    expect(isProtocolDeclared("/api/no/such/route", declared)).toBe(false)
    expect(protocolDeclaredApiPaths(path.join(PROTOCOL_GROUPS, "no-such-dir")).size).toBe(0)
  })
})
