import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


const root = path.join(import.meta.dir, "..", "src")
const communityDir = path.join(root, "community")

const EXTRA_MODULES = [path.join(root, "instance-identity-store.ts")]

const exportedFunctions = (source: string): string[] => {
  if (source.includes("export interface Interface {")) return []
  return [...source.matchAll(/export const (\w+) = \(/g)].map((match) => match[1]!)
}

const declaredMethods = (source: string): string[] => {
  const start = source.indexOf("export interface Interface {")
  if (start < 0) return []
  const end = source.indexOf("\n}", start)
  const block = source.slice(start, end)
  return [...block.matchAll(/readonly (\w+): \(/g)].map((match) => match[1]!)
}

const FRAMEWORK = new Set([
  "Effect",
  "Layer",
  "Schema",
  "Option",
  "Either",
  "Cause",
  "Exit",
  "Fiber",
  "Stream",
  "Chunk",
  "Duration",
  "Clock",
  "Console",
  "Context",
  "Ref",
  "Deferred",
  "Queue",
  "Scope",
  "Predicate",
  "Array",
  "Record",
  "String",
  "Number",
  "Boolean",
  "Object",
  "JSON",
  "Math",
  "Promise",
  "Date",
  "Order",
  "Equal",
  "Hash",
  "Struct",
  "Tuple",
  "Data",
  "Match",
  "Config",
  "Logger",
  "Metric",
])

const calls = (source: string, method: string): boolean => {
  const needle = "." + method + "("
  for (let at = source.indexOf(needle); at >= 0; at = source.indexOf(needle, at + 1)) {
    let start = at
    while (start > 0 && /[A-Za-z0-9_$]/.test(source[start - 1]!)) start--
    if (!FRAMEWORK.has(source.slice(start, at))) return true
  }
  return false
}

const namespaceOf = (source: string): string | undefined => /export \* as (\w+) from/.exec(source)?.[1]

const sourcesExcept = (exclude: string): string[] => {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      /**
       * ⚠️ `.tsx` TOO, and its absence was a real blind spot (found 2026-08-18): the app's callers
       * are components, so a capability used ONLY from the UI read as an orphan here and would have
       * been reported as dead code to whoever came to prune it. `community/address.ts` was flagged
       * the moment the Community panel became its only external caller.
       */ else if (
        (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
        !entry.name.endsWith(".test.ts") &&
        !entry.name.endsWith(".test.tsx") &&
        full !== exclude
      )
        files.push(full)
    }
  }
  walk(root)
  for (const sibling of ["novaclaw/src", "app/src"]) {
    const dir = path.join(root, "..", "..", sibling)
    if (fs.existsSync(dir)) walk(dir)
  }
  return files
}

const EXPECTED_ORPHANS: Record<string, string> = {
  "reconcile.ts#idsIn":
    "internal helper: `answerIds` in this same file is what the wire calls — it applies the bucket and id ceilings the anonymous door needs (Codex P1), and a caller reaching past it would be reaching past the bound. Exported so the UNBOUNDED shape stays testable beside the bounded one",
  "admission.ts#make":
    "test-only constructor: the product uses the process-wide `current()`, exactly as `Offline` and `CommunityConsent` do — a per-request governor is a governor that resets every request, which is one that does nothing. Exported so the counters can be exercised without touching the live one",
  "admission.ts#reset":
    "test-only: forgets the process-wide counters so one file's flood cannot refuse the next file's first request. Its callers live in `packages/novaclaw`'s server tests, which this ledger does not scan",
  "contacts.ts#follow":
    "internal helper: followAll walks the chain link by link with it, and followAll IS the caller the network reaches — a bag of statements arrives unordered, so single-stepping is never the entry point",
  "search.ts#consider":
    "internal: the wire in this same file calls it on every received query — it is the door, not a capability waiting for one",
  "search.ts#widen":
    "internal: `broadcast` in this same file waves through it, widening only when a wave under-delivers",
  "address.ts#splitAnnounce":
    "internal helper: `isAnnounceable` in this same file IS its only caller — exported so the parse can be pinned directly, which is the half that was wrong before (a regex accepted `example.com:99999` and rejected `[2001:db8::1]:4096`). Asserting host and port beats inferring them from a boolean",
  "dht.ts#parse":
    "internal helper: `find` in this same file parses the sidecar's reply with it — exported so the validation of data that arrived from strangers through a DHT can be tested without spawning a Rust binary",
  "dht.ts#binaryPath":
    "internal helper: `find` resolves the sidecar through it — exported so a packaged build can be pointed at its own copy and so the override can be asserted",
  "seeds.ts#parse":
    "internal helper: `resolve` in this same file calls it on whatever DNS returned — exported so the chunk-joining and the bound can be exercised without a network, which is the part most likely to be wrong",
  "reconcile.ts#bucketOf":
    "internal helper called by summarize/idsIn in the same file; exported to test the both-sides-agree rule",
  "seal.ts#parsePublic":
    "internal helper used by seal/unseal in the same file; exported to test that a peer's malformed key is refused rather than thrown on",
  "agent-inbox.ts#framed":
    "internal helper: `deliver` in this same file frames a peer Nova's message with it — exported so the frame around a stranger's words can be asserted without a session store",
  "work.ts#solve":
    "internal helper called by prove() in the same file; exported so the difficulty table in `work.test.ts` can be measured directly",
}

const sourceText = new Map<string, string>()
const readSources = (exclude: string): string[] =>
  sourcesExcept(exclude).map((other) => {
    const cached = sourceText.get(other)
    if (cached !== undefined) return cached
    const text = fs.readFileSync(other, "utf8")
    sourceText.set(other, text)
    return text
  })

describe("community capabilities have callers", () => {
  const modules = [
    ...fs
      .readdirSync(communityDir)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".sql.ts") && !name.endsWith(".test.ts"))
      .map((name) => path.join(communityDir, name)),
    ...EXTRA_MODULES,
  ]

  for (const file of modules) {
    const moduleName = path.basename(file)
    const source = fs.readFileSync(file, "utf8")
    const methods = [...declaredMethods(source), ...exportedFunctions(source)]
    const namespace = namespaceOf(source)
    if (methods.length === 0) continue

    test(`${moduleName}: ${methods.length} capability(ies) are each used somewhere`, () => {
      const others = readSources(file)
      const orphans = methods.filter((method) => {
        const key = `${moduleName}#${method}`
        if (key in EXPECTED_ORPHANS) return false
        return !others.some((other) => (namespace === undefined || other.includes(namespace)) && calls(other, method))
      })
      expect(orphans, `${moduleName} declares capabilities nothing calls: ${orphans.join(", ")}`).toEqual([])
    })
  }
})
