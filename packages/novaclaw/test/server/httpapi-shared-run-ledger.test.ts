import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "@novaclaw/core/test/source-scan"


const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..")

const SCAN_DIR = path.join(ROOT, "packages/novaclaw/test/server")

const SELF = "packages/novaclaw/test/server/httpapi-shared-run-ledger.test.ts"

const RUNNER = "packages/novaclaw/test/lib/effect.ts"

interface Source {
  readonly name: string
  readonly text: string
}


function collect(dir: string): Source[] {
  const out: Source[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".d.ts")) continue
    const name = path.relative(ROOT, path.join(dir, entry.name)).replaceAll("\\", "/")
    if (name === SELF) continue
    out.push({ name, text: stripComments(fs.readFileSync(path.join(dir, entry.name), "utf8")) })
  }
  return out
}

const sources = collect(SCAN_DIR)
const runner: Source = {
  name: RUNNER,
  text: stripComments(fs.readFileSync(path.join(ROOT, RUNNER), "utf8")),
}

const consumesHttpApiLayer = (file: Source) => /\bhttpApiLayer\b/.test(file.text)

const usesIsolatedRunner = (file: Source) => /\btestEffect\s*\(/.test(file.text)
const usesSharedRunner = (file: Source) => /\btestEffectShared\s*\(/.test(file.text)

const LEDGER = new Map<string, string>([
  [
    "packages/novaclaw/test/server/httpapi-experimental.test.ts",
    "PROVISIONS A FILE-SPECIFIC CONFIG DOCUMENT (`mcp.servers.demo`) and there is no undo for it. " +
      "`tmpdirScoped({ config })` writes through `applyConfigScoped`, which provisions into the " +
      "AMBIENT memo map and — unlike the async `tmpdir()` flavour — records nothing in fixture.ts's " +
      "`provisioned` ledger. Isolated that write lands in a private `:memory:` database and dies with " +
      "the test; SHARED it lands in the store the whole process reads, and `sweepDataPlane` " +
      "deliberately does not clear the config plane. MEASURED 2026-07-29: converting this file alone " +
      "turned the four `mcp HttpApi` suites in httpapi-mcp.test.ts from FAIL to PASS — not because " +
      "they were fixed, but because they were reading THIS file's leaked `demo` server " +
      "(`bun test httpapi-experimental.test.ts httpapi-mcp.test.ts` → 3 pass/4 fail isolated, " +
      "7 pass/0 fail shared). Un-ledger it when `applyConfigScoped` gains the undo bookkeeping.",
  ],
  [
    "packages/novaclaw/test/server/httpapi-session-v2.test.ts",
    "Same class as httpapi-experimental, and worse in shape: it provisions " +
      "`testProviderConfig(llm.url)`, i.e. `providers.test.api.url` pointing at a TestLLMServer whose " +
      "port is different every test. The config stores MERGE rather than replace, so on the shared " +
      "map a later reader inherits a URL whose listener is gone — the exact hazard fixture.ts warns " +
      "about above `provisioned` ('the previous test's api.url survives the fold'). " +
      "⚠️ It also hits a SECOND obstacle worth knowing before anyone retries: its `withFakeLlm` does a " +
      "nested `Effect.provide(TestLLMServer.layer)`, and a nested provide inherits the ambient memo " +
      "map, so under the shared runner the fake LLM resolves the PINNED `HttpRouter.layer` and dies " +
      "with `Method 'POST' already declared for route '/v1/chat/completions'` on the second test. " +
      "`Effect.provide(Layer.fresh(TestLLMServer.layer))` fixes that half (measured); only the config " +
      "undo is missing.",
  ],
])

const offenders = (files: readonly Source[]): string[] =>
  files
    .filter((file) => consumesHttpApiLayer(file) && !LEDGER.has(file.name))
    .filter((file) => usesIsolatedRunner(file))
    .map((file) => `${file.name} → testEffect( on an httpApiLayer graph; use testEffectShared(`)
    .sort()

const MECHANISM_MARKERS = ["memoMap", "Scope.makeUnsafe()", "pinLayer", "sharedRunFor(layer)"] as const

const missingMechanism = (text: string): string[] => MECHANISM_MARKERS.filter((marker) => !text.includes(marker))

describe("the sweep", () => {
  test("actually has test/server to look at", () => {
    expect(sources.length).toBeGreaterThan(30)
    expect(sources.filter(consumesHttpApiLayer).length).toBeGreaterThanOrEqual(10)
  })

  test("reaches the files that compose the layer, and the one that defines it", () => {
    const consumers = new Set(sources.filter(consumesHttpApiLayer).map((file) => file.name))
    for (const name of [
      "packages/novaclaw/test/server/httpapi-sync.test.ts",
      "packages/novaclaw/test/server/httpapi-layer.ts",
    ])
      expect(consumers, `${name} is not in the sweep`).toContain(name)
  })
})

describe("httpApiLayer suites run on the shared memo map", () => {
  test("no unledgered consumer uses the isolated runner", () => {
    expect(offenders(sources)).toEqual([])
  })

  test("the ledger can only SHRINK — a converted or vanished entry must be deleted from it", () => {
    const stale: string[] = []
    for (const name of LEDGER.keys()) {
      const file = sources.find((item) => item.name === name)
      if (file === undefined) {
        stale.push(`${name} (no longer exists — drop the ledger entry)`)
        continue
      }
      if (!consumesHttpApiLayer(file)) stale.push(`${name} (no longer composes httpApiLayer — drop the ledger entry)`)
      else if (!usesIsolatedRunner(file)) stale.push(`${name} (already on testEffectShared — drop the ledger entry)`)
    }
    expect(stale).toEqual([])
  })

  test("the converted suites really do reach the shared runner", () => {
    const silent = sources
      .filter((file) => consumesHttpApiLayer(file) && !LEDGER.has(file.name))
      .filter((file) => file.name !== "packages/novaclaw/test/server/httpapi-layer.ts")
      .filter((file) => !usesSharedRunner(file) && !usesIsolatedRunner(file))
      .map((file) => `${file.name} (composes httpApiLayer but names no runner)`)
      .sort()
    expect(silent).toEqual([])
  })

  test("the runner still PINS the graph in the shared memo map", () => {
    expect(missingMechanism(runner.text), `${RUNNER} no longer pins the shared graph`).toEqual([])
  })
})

describe("the guard actually bites (negative control)", () => {
  test("it separates the two runner spellings", () => {
    expect(usesIsolatedRunner({ name: "x", text: "const it = testEffect(httpApiLayer)" })).toBe(true)
    expect(usesIsolatedRunner({ name: "x", text: "const it = testEffectShared(httpApiLayer)" })).toBe(false)
    expect(usesSharedRunner({ name: "x", text: "const it = testEffectShared(httpApiLayer)" })).toBe(true)
    expect(usesIsolatedRunner({ name: "x", text: `import { testEffectShared } from "../lib/effect"` })).toBe(false)
  })

  test("it separates a graph consumer from a mere request helper", () => {
    expect(consumesHttpApiLayer({ name: "x", text: `import { httpApiLayer } from "./httpapi-layer"` })).toBe(true)
    expect(consumesHttpApiLayer({ name: "x", text: `import { requestInDirectory } from "./httpapi-layer"` })).toBe(
      false,
    )
    expect(consumesHttpApiLayer({ name: "x", text: stripComments("// uses httpApiLayer\nconst x = 1") })).toBe(false)
  })

  test("an unledgered offender is what the sweep reports", () => {
    const synthetic: Source = {
      name: "packages/novaclaw/test/server/rogue.test.ts",
      text: "const it = testEffect(Layer.mergeAll(Database.defaultLayer, httpApiLayer))",
    }
    expect(offenders([synthetic])).toEqual([
      "packages/novaclaw/test/server/rogue.test.ts → testEffect( on an httpApiLayer graph; use testEffectShared(",
    ])
    const ledgered = new Map(LEDGER)
    ledgered.set(synthetic.name, "synthetic")
    expect(
      [synthetic].filter((file) => consumesHttpApiLayer(file) && !ledgered.has(file.name)).map((file) => file.name),
    ).toEqual([])
  })

  test("a runner that stopped pinning is what the mechanism check reports", () => {
    const regressed = `const sharedRun: Runner = (value, layer) =>
      Effect.gen(function* () {
        const scope = yield* Scope.make()
        const ctx = yield* Layer.buildWithMemoMap(layer, memoMap, scope)
        yield* Scope.close(scope, Exit.void)
      })`
    expect(missingMechanism(regressed)).toEqual(["Scope.makeUnsafe()", "pinLayer", "sharedRunFor(layer)"])
    expect(missingMechanism("const run = (v, l) => Effect.provide(v, l)")).toEqual([...MECHANISM_MARKERS])
    expect(missingMechanism(runner.text)).toEqual([])
  })
})
