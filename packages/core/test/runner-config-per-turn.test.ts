import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { Config } from "@novaclaw/core/config"
import { ConfigContext } from "@novaclaw/core/config/context"
import { ConfigToolRouting } from "@novaclaw/core/config/tool-routing"
import { ConfigProviderConnection } from "@novaclaw/core/config/provider-connection"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Location } from "@novaclaw/core/location"
import { LocationServiceMap } from "@novaclaw/core/location-services"
import { AbsolutePath } from "@novaclaw/core/schema"
import { HarnessConfig } from "@novaclaw/core/session/runner/harness-config"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { Database } from "../src/database/database"
import { EventV2 } from "../src/event"
import { SettingsConfigStore } from "../src/settings-config-store"


const coreSrc = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "src")
const runnerPath = path.join(coreSrc, "session", "runner", "llm.ts")


const document = (info: ConstructorParameters<typeof Config.Info>[0]) =>
  new Config.Document({ type: "document", info: new Config.Info(info) })

describe("HarnessConfig.derive", () => {
  test("an empty config yields the compiled defaults the runner used to hardcode", () => {
    const derived = HarnessConfig.derive([])
    expect(derived.expertiseHint).toBeUndefined()
    expect(derived.quality.enabled).toBe(false)
    expect(derived.quality.cadence).toBe(2)
    expect(derived.shell).toBe(HarnessConfig.DEFAULT_AGENT_SHELL)
    expect(derived.strict).toBeUndefined()
    expect(derived.affective).toBeUndefined()
    expect(derived.providerStallTimeoutMs).toBe(ConfigProviderConnection.DEFAULT_STALL_TIMEOUT_MS)
    expect(derived.providerAttemptTimeoutMs).toBe(ConfigProviderConnection.DEFAULT_ATTEMPT_TIMEOUT_MS)
  })

  test("every key is picked up, and later documents win (the `latest` fold)", () => {
    const derived = HarnessConfig.derive(
      [
        document({ expertise: "developer" }),
        document({
          expertise: "normal",
          tool_routing: new ConfigToolRouting.Info({
            rules: [new ConfigToolRouting.Rule({ model: "qwen", tools: { write: false } })],
          }),
          provider_connection: new ConfigProviderConnection.Info({
            stall_timeout_ms: 420_000,
            attempt_timeout_ms: 600_000,
          }),
        }),
      ],
      { shell: "/bin/supplied" },
    )
    expect(derived.expertiseHint).toBe(HarnessConfig.EXPERTISE_HINT)
    expect(derived.quality).toMatchObject({ enabled: false, cadence: 2 })
    expect(derived.shell).toBe("/bin/supplied")
    expect(derived.strict).toBeUndefined()
    expect(derived.affective).toBeUndefined()
    expect(derived.context).toBeUndefined()
    expect(derived.toolRouting?.rules[0]?.tools).toEqual({ write: false })
    expect(derived.providerStallTimeoutMs).toBe(420_000)
    expect(derived.providerAttemptTimeoutMs).toBe(600_000)
  })

  test("the supplied shell wins over the pure-test default", () => {
    expect(HarnessConfig.derive([]).shell).toBe(HarnessConfig.DEFAULT_AGENT_SHELL)
    expect(HarnessConfig.derive([], { shell: "/bin/supplied" }).shell).toBe("/bin/supplied")
  })

  test("it holds no state — two derivations from different entries never share an answer", () => {
    const on = HarnessConfig.withOfficer(HarnessConfig.derive([]), { qualityConfig: { enabled: true } })
    const off = HarnessConfig.withOfficer(HarnessConfig.derive([]), { qualityConfig: { enabled: false } })
    const onAgain = HarnessConfig.withOfficer(HarnessConfig.derive([]), { qualityConfig: { enabled: true } })
    expect([on.quality.enabled, off.quality.enabled, onAgain.quality.enabled]).toEqual([true, false, true])
  })
})

describe("HarnessConfig.withOfficer", () => {
  const instance = () => HarnessConfig.derive([])

  test("no officer layer is the derivation itself, by reference", () => {
    const derived = instance()
    expect(HarnessConfig.withOfficer(derived, undefined)).toBe(derived)
  })

  test("officer Strict detail overlays the shipped base field-wise", () => {
    const derived = HarnessConfig.withOfficer(instance(), { strict: { enabled: true, attempts: 3, wallMinutes: 45 } })
    expect(derived.strict).toMatchObject({ enabled: true, attempts: 3, wallMinutes: 45 })
  })

  test("officer Quality and Context override instance settings for the selected turn", () => {
    const base = HarnessConfig.derive([])
    const first = HarnessConfig.withOfficer(base, {
      qualityConfig: { enabled: true, cadence: 3 },
      context: new ConfigContext.Info({ enabled: false }),
    })
    const second = HarnessConfig.withOfficer(base, { qualityConfig: { enabled: false } })
    expect(first.quality).toMatchObject({ enabled: true, cadence: 3 })
    expect(first.context?.enabled).toBe(false)
    expect(second.quality.enabled).toBe(false)
    expect(base.quality.cadence).toBe(2)
  })

  test("officer affective detail is the whole answer now", () => {
    const derived = HarnessConfig.withOfficer(instance(), {
      affective: { temperature: 0.4 },
    })
    expect(derived.affective).toMatchObject({ temperature: 0.4 })
  })

  test("an officer that declares nothing observable changes nothing observable", () => {
    const base = instance()
    const derived = HarnessConfig.withOfficer(base, { strict: {}, affective: {} })
    expect(derived.strict?.enabled).toBe(base.strict?.enabled)
    expect(derived.strict?.verification).toBe(base.strict?.verification)
    expect(derived.affective).toEqual(base.affective)
  })

  test("per-turn members ride along untouched — the fold changes answers, never the shape", () => {
    const derived = HarnessConfig.withOfficer({ ...instance(), marker: "turn-scoped" }, { strict: { enabled: true } })
    expect(derived).toMatchObject({ marker: "turn-scoped" })
    expect(derived.strict).toMatchObject({ enabled: true })
  })
})


const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, EventV2.node, SettingsConfigStore.node, LocationServiceMap.node]),
  ),
)

const withLocation = <A, E, R>(body: (location: Location.Ref) => Effect.Effect<A, E, R>) =>
  Effect.acquireRelease(
    Effect.promise(() => tmpdir()),
    (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
  ).pipe(Effect.flatMap((dir) => body(Location.Ref.make({ directory: AbsolutePath.make(dir.path) }))))

const HARNESS_KEYS = ["expertise", "tool_routing"] as const
const REMOVED_HARNESS_KEYS = ["strict", "affective", "introspection", "quality", "context", "compaction"] as const

describe("the harness derivation follows the settings store", () => {
  it.live("a Settings edit reaches every harness key on the NEXT derivation — no layer rebuild", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const store = yield* SettingsConfigStore.Service
          yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const derive = Effect.fnUntraced(function* () {
              return HarnessConfig.derive(yield* config.entries())
            })

            for (const key of REMOVED_HARNESS_KEYS) yield* store.set(key, { enabled: true, cadence: 5 })
            for (const key of HARNESS_KEYS) yield* store.remove(key)
            const before = yield* derive()
            expect(before.expertiseHint).toBeUndefined()
            expect(before.quality.enabled).toBe(false)
            expect(before.shell).toBe(HarnessConfig.DEFAULT_AGENT_SHELL)
            expect(before.strict).toBeUndefined()
            expect(before.affective).toBeUndefined()
            expect(before.context).toBeUndefined()
            expect(before.toolRouting).toBeUndefined()

            yield* store.set("expertise", "normal")
            yield* store.set("tool_routing", { rules: [{ provider: "qwen", tools: { write: false } }] })

            const after = yield* derive()
            expect(after.expertiseHint).toBe(HarnessConfig.EXPERTISE_HINT)
            expect(after.quality).toMatchObject({ enabled: false, cadence: 2 })
            expect(after.shell).toBe(HarnessConfig.DEFAULT_AGENT_SHELL)
            expect(after.strict).toBeUndefined()
            expect(after.affective).toBeUndefined()
            expect(after.context).toBeUndefined()
            expect(after.toolRouting?.rules[0]?.tools).toEqual({ write: false })

            for (const key of HARNESS_KEYS) yield* store.remove(key)
            for (const key of REMOVED_HARNESS_KEYS) yield* store.remove(key)
            const restored = yield* derive()
            expect(restored.expertiseHint).toBeUndefined()
            expect(restored.quality.enabled).toBe(false)
            expect(restored.shell).toBe(HarnessConfig.DEFAULT_AGENT_SHELL)
            expect(restored.strict).toBeUndefined()
            expect(restored.context).toBeUndefined()
            expect(restored.toolRouting).toBeUndefined()
          }).pipe(Effect.provide(LocationServiceMap.Service.get(location)))
        }),
      ),
    ),
  )
})


const DERIVATIONS = [
  "config.entries()",
  "Config.latest(",
  "HarnessConfig.derive(",
  "Quality.resolve(",
  "SessionCompaction.make(",
] as const

const DERIVATION_HOME = "harnessConfig"

type Declaration = { readonly name: string; readonly text: string }

const codeOnly = (text: string) =>
  text
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim()
      return !trimmed.startsWith("//") && !trimmed.startsWith("*") && !trimmed.startsWith("/*")
    })
    .join("\n")

const layerScopeDeclarations = (source: string): Declaration[] => {
  const lines = source.split("\n")
  const declarations: Declaration[] = []
  for (let i = 0; i < lines.length; i++) {
    const head = /^ {4}(?:const|let|var) ([A-Za-z0-9_$]+)/.exec(lines[i]!)
    if (!head) continue
    const body = [lines[i]!]
    for (let j = i + 1; j < lines.length && !/^ {0,4}\S/.test(lines[j]!); j++) body.push(lines[j]!)
    declarations.push({ name: head[1]!, text: body.join("\n") })
  }
  return declarations
}

describe("runner/llm.ts derives the harness per TURN, never at layer scope", () => {
  const source = codeOnly(readFileSync(runnerPath, "utf8"))
  const declarations = layerScopeDeclarations(source)

  test("the ratchet's own parser still finds the layer body", () => {
    expect(declarations.length, "layer-scope declaration scan found nothing — the parser is broken").toBeGreaterThan(20)
    for (const name of [DERIVATION_HOME, "run", "runTurn", "runTurnAttempt", "runStrictDrain"])
      expect(
        declarations.map((entry) => entry.name),
        `layer-scope declaration \`${name}\` not found`,
      ).toContain(name)
  })

  test("no layer-scope declaration derives a runtime-editable value", () => {
    for (const declaration of declarations) {
      if (declaration.name === DERIVATION_HOME) continue
      for (const call of DERIVATIONS)
        expect(
          declaration.text.includes(call),
          `runner/llm.ts: \`${declaration.name}\` derives config at LAYER scope (\`${call}\`) — it would freeze at location boot, which is the B7/ruling-3 defect`,
        ).toBe(false)
    }
  })

  test("the derivation home is a suspended computation, not a value", () => {
    const home = declarations.find((entry) => entry.name === DERIVATION_HOME)
    expect(home, "runner/llm.ts: the `harnessConfig` declaration is gone").toBeDefined()
    expect(
      /^ {4}const harnessConfig = Effect\.fn\(/.test(home!.text),
      "runner/llm.ts: `harnessConfig` is no longer an `Effect.fn` — a value here re-freezes the harness",
    ).toBe(true)
    expect(
      source.split("config.entries()").length - 1,
      "runner/llm.ts: `config.entries()` is read somewhere other than `harnessConfig`",
    ).toBe(1)
    expect(
      home!.text.includes("yield* agents.select(officerID)"),
      "runner/llm.ts: an officer snapshot captured before the turn would keep Quality and Context stale",
    ).toBe(true)
  })

  test("the turn loop re-derives before every turn", () => {
    const loop = source.indexOf("while (needsContinuation) {")
    const turn = source.indexOf("const result = yield* runTurn(", loop)
    expect(loop, "runner/llm.ts: the turn loop is gone — re-point this ratchet").toBeGreaterThan(0)
    expect(turn, "runner/llm.ts: the `runTurn` call moved out of the turn loop").toBeGreaterThan(loop)
    expect(
      source.slice(loop, turn).includes("yield* harnessConfig(handoff.agent as AgentV2.ID)"),
      "runner/llm.ts: the turn loop no longer re-derives the harness — every turn after the first would run on stale settings",
    ).toBe(true)
    expect(
      source.includes("const result = yield* runTurn(input.sessionID, harness, promotion, step)"),
      "runner/llm.ts: the per-turn harness is no longer threaded into `runTurn`",
    ).toBe(true)
  })

  test("the turn applies live routing after agent permissions and reuses the exact horizon for recovery", () => {
    expect(
      source.includes("ConfigToolRouting.offered(harness.toolRouting"),
      "runner/llm.ts no longer compiles the live tool-routing table for the turn",
    ).toBe(true)
    expect(
      /PermissionV2\.horizonLayers\(\{\s*agent:\s*agent\.info\?\.permissions,/.test(source),
      "runner/llm.ts no longer hands agent permissions (as the first horizon layer) to the same materialization as routing",
    ).toBe(true)
    expect(
      source.includes("providerID: modelRef?.providerID ?? model.provider") &&
        source.includes("modelID: modelRef?.id ?? model.id"),
      "runner/llm.ts no longer routes on stable catalog identity with a wire-identity fallback",
    ).toBe(true)
    expect(
      source.includes("offeredTools: toolMaterialization?.definitions.map") &&
        source.includes("TextualCall.detect(finalText, result.offeredTools)"),
      "textual-call recovery no longer uses the exact horizon advertised for the provider turn",
    ).toBe(true)
  })
})
