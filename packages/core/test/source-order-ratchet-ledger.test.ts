import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { stripComments } from "./lib/source-scan"

const ROOT = join(import.meta.dir, "..", "..", "..")
const SCAN_ROOTS = ["packages"] as const
const SKIP_DIRS = new Set([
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

const KNOWN_RAW_SOURCE_ORDER_RATCHETS = [
  "packages/app/src/app-routes.test.ts",
  "packages/app/src/components/agent-pure-chat-boundary.test.ts",
  "packages/app/src/components/dialog-select-model.test.ts",
  "packages/app/src/components/session/session-activity-indicators.test.ts",
  "packages/app/src/components/settings-v2/dialog-new-model.test.ts",
  "packages/app/src/components/settings-v2/models-enablement.test.ts",
  "packages/app/src/components/settings-v2/settings-screen.test.ts",
  "packages/app/src/context/global-sync/instance-recovery.test.ts",
  "packages/app/src/context/server-sdk.test.ts",
  "packages/core/src/jh/store.test.ts",
  "packages/core/test/colleague-tool.test.ts",
  "packages/core/test/community-peers.test.ts",
  "packages/core/test/community-tool-ask.test.ts",
  "packages/core/test/community-tool-say.test.ts",
  "packages/core/test/runner-config-per-turn.test.ts",
  "packages/core/test/session-compaction.test.ts",
  "packages/core/test/session-provider-recovery-notice.test.ts",
  "packages/core/test/session-recovery-decision.test.ts",
  "packages/core/test/session-scheduler-concurrency.test.ts",
  "packages/desktop/electron-builder.config.test.ts",
  "packages/novaclaw/src/session-worker/interaction-handler-deps.test.ts",
  "packages/novaclaw/test/cli/run/incomplete.test.ts",
  "packages/novaclaw/test/control-plane/workspace-layer-mirrors.test.ts",
  "packages/novaclaw/test/reassignment-wiring.test.ts",
  "packages/novaclaw/test/server/api-mount-parity.test.ts",
  "packages/novaclaw/test/server/community-ask.test.ts",
]

const KNOWN_HAND_ROLLED_COMMENT_STRIPPERS = [
  "packages/app/src/utils/settled-resource-ledger.test.ts",
  "packages/core/test/plugin-capability-declaration.test.ts",
  "packages/novaclaw/test/control-plane/workspace-layer-mirrors.test.ts",
  "packages/protocol/test/context-key-uniqueness.test.ts",
  "packages/sdk/js/test/zero-runtime-dependencies.test.ts",
  "packages/session-ui/src/v2/components/native-transcript-literals.test.ts",
]

const testFiles = (): string[] => {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith(".test.ts") || entry.name.endsWith(".test.tsx")) found.push(full)
    }
  }
  for (const root of SCAN_ROOTS) walk(join(ROOT, root))
  return found
}

const READS_A_FILE = /readFileSync|Bun\.file\(/
const BINDING_WINDOW = 320

const sourceNames = (source: string): Set<string> => {
  const bindings: { name: string; text: string }[] = []
  const declare = /(?:^|\n)\s*(?:export\s+)?(?:const|let|var|function|async function)\s+([A-Za-z_$][\w$]*)/g
  for (const match of source.matchAll(declare)) {
    const name = match[1]!
    const at = (match.index ?? 0) + match[0].lastIndexOf(name)
    bindings.push({ name, text: source.slice(at, at + BINDING_WINDOW) })
  }
  const names = new Set<string>()
  let changed = true
  while (changed) {
    changed = false
    for (const { name, text } of bindings) {
      if (names.has(name)) continue
      const reachesFile =
        READS_A_FILE.test(text) || [...names].some((known) => new RegExp(`\\b${known}\\b`).test(text))
      if (reachesFile) {
        names.add(name)
        changed = true
      }
    }
  }
  return names
}

const positionNames = (source: string, sources: Set<string>): Set<string> => {
  const names = new Set<string>()
  const bind = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*([^;\n]*)\.indexOf\(/g
  for (const match of source.matchAll(bind)) {
    const [, name, receiver] = match
    if (name && receiver && [...sources].some((source) => receiver.includes(source))) names.add(name)
  }
  return names
}

const comparesPositions = (source: string, names: Set<string>) =>
  [...source.matchAll(/toBe(?:Less|Greater)Than\(\s*([^)]*?)\s*\)/g)].some((match) => {
    const argument = match[1] ?? ""
    return names.has(argument) || (names.size > 0 && /\.indexOf\(/.test(argument))
  })

const isRawSourceOrderRatchet = (contents: string) => {
  if (!/readFileSync|import\.meta\.dir/.test(contents)) return false
  if (/stripComments/.test(contents)) return false
  const sources = sourceNames(contents)
  if (sources.size === 0) return false
  const positions = positionNames(contents, sources)
  return positions.size > 0 && comparesPositions(contents, positions)
}

const definesOwnCommentStripper = (contents: string) =>
  /(?:function|const)\s+blankComments\b/.test(contents) ||
  /(?:function|const)\s+(?:strip|remove|drop)Comments?\b/.test(contents)

describe("a source-order ratchet must not read comments", () => {
  const scanned = testFiles().map((path) => {
    const relativePath = relative(ROOT, path).replaceAll("\\", "/")
    return { path: relativePath, parsed: stripComments(readFileSync(path, "utf8"), relativePath) }
  })

  const rawOrderRatchets = scanned
    .filter((entry) => isRawSourceOrderRatchet(entry.parsed))
    .map((entry) => entry.path)
    .sort()

  const ownStrippers = scanned
    .filter((entry) => definesOwnCommentStripper(entry.parsed))
    .map((entry) => entry.path)
    .sort()

  test("no ratchet asserts an order by indexing raw, comment-bearing source", () => {
    const unlisted = rawOrderRatchets.filter((path) => !KNOWN_RAW_SOURCE_ORDER_RATCHETS.includes(path))
    expect(
      unlisted,
      unlisted.length
        ? "These assert an order in source text WITHOUT stripComments, so a comment can invert them.\n" +
            "  Fix: import { stripComments } from \"@novaclaw/core/test/source-scan\" and grep its output.\n" +
            "  Do NOT hand-roll a regex strip — test/lib/source-scan.ts records that deleting real code.\n" +
            `  Offenders:\n${unlisted.map((p) => `    ${p}`).join("\n")}`
        : "",
    ).toEqual([])
  })

  test("🔴 the raw ledger only shrinks — a fixed ratchet must leave the list", () => {
    const fixed = KNOWN_RAW_SOURCE_ORDER_RATCHETS.filter((path) => !rawOrderRatchets.includes(path))
    expect(
      fixed,
      fixed.length
        ? `These no longer trip the detector, so the entry is stale — remove it:\n${fixed
            .map((p) => `    ${p}`)
            .join("\n")}`
        : "",
    ).toEqual([])
  })

  test("no test hand-rolls a comment stripper when the AST one is shared", () => {
    const unlisted = ownStrippers.filter((path) => !KNOWN_HAND_ROLLED_COMMENT_STRIPPERS.includes(path))
    expect(
      unlisted,
      unlisted.length
        ? "These define their own comment strip. A string-aware strip is better than none and strictly\n" +
            "  worse than the parser, which cannot disagree with the compiler about what a comment is.\n" +
            "  Fix: import { stripComments } from \"@novaclaw/core/test/source-scan\".\n" +
            `  Offenders:\n${unlisted.map((p) => `    ${p}`).join("\n")}`
        : "",
    ).toEqual([])
  })

  test("🔴 the hand-rolled ledger only shrinks", () => {
    const fixed = KNOWN_HAND_ROLLED_COMMENT_STRIPPERS.filter((path) => !ownStrippers.includes(path))
    expect(
      fixed,
      fixed.length
        ? `These no longer define their own strip, so the entry is stale — remove it:\n${fixed
            .map((p) => `    ${p}`)
            .join("\n")}`
        : "",
    ).toEqual([])
  })

  test("the detector still finds something — a guard that finds nothing is a guard that is off", () => {
    expect(rawOrderRatchets.length, "the raw-order ledger must not be silently empty").toBeGreaterThan(0)
    expect(rawOrderRatchets.length, "ledger and detector disagree on the population").toBe(
      KNOWN_RAW_SOURCE_ORDER_RATCHETS.length,
    )
    expect(ownStrippers.length, "the hand-rolled-stripper ledger must not be silently empty").toBeGreaterThan(0)
    expect(ownStrippers.length, "ledger and detector disagree on the population").toBe(
      KNOWN_HAND_ROLLED_COMMENT_STRIPPERS.length,
    )
  })
})
