import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Effect, Layer } from "effect"
import { saveSessionRecipe, storeRootIn } from "@novaclaw/core/adhoc-tools"
import { AdhocGuidance } from "@novaclaw/core/adhoc-tools/guidance"
import { Config } from "@novaclaw/core/config"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Global } from "@novaclaw/core/global"
import { PermissionV2 } from "@novaclaw/core/permission"
import { SessionV2 } from "@novaclaw/core/session"
import { SystemContext } from "@novaclaw/core/system-context"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { DefineToolTool } from "@novaclaw/core/tool/define-tool"
import { ToolManualTool } from "@novaclaw/core/tool/tool-manual"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { tmpdir } from "./fixture/tmpdir"
import { it } from "./lib/effect"
import { bypassedPolicyGate, executeTool, toolIdentity } from "./lib/tool"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { stripComments } from "./lib/source-scan"


const sessionID = SessionV2.ID.make("ses_adhoc_store_root")

const recipe = {
  name: "weather",
  description: "Fetch a forecast",
  manual: "curl http://example.test/weather?q=<city>",
}

const outputStore = Layer.mock(ToolOutputStore.Service, {
  bound: (input) => Effect.succeed({ output: input.output, outputPaths: [] }),
})

const permission = Layer.mock(PermissionV2.Service, { assert: () => Effect.void })

const withBoth = <A, E, R>(
  body: (input: {
    root: string
    guidance: AdhocGuidance.Interface
    registry: ToolRegistry.Interface
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.promise(() => tmpdir()),
    (tmp) =>
      Effect.gen(function* () {
        return yield* body({
          root: storeRootIn(tmp.path),
          guidance: yield* AdhocGuidance.Service,
          registry: yield* ToolRegistry.Service,
        })
      }).pipe(
        Effect.provide(
          AppNodeBuilder.build(
            LayerNode.group([
              ToolRegistry.node,
              ToolRegistry.toolsNode,
              AdhocGuidance.node,
              ToolManualTool.node,
              DefineToolTool.node,
            ]),
            [
              [Global.node, Global.layerWith({ data: tmp.path })],
              [ToolOutputStore.node, outputStore],
              [ToolPolicyGate.node, bypassedPolicyGate],
              [PermissionV2.node, permission],
              [Config.node, Layer.succeed(Config.Service, Config.Service.of({ entries: () => Effect.succeed([]) }))],
            ],
          ),
        ),
      ),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  )

describe("the ad-hoc store root is resolved once, through Global.Service", () => {
  it.live("the prompt lists a session recipe and tool_manual can open it — same graph, same root", () =>
    withBoth(({ root, guidance, registry }) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => saveSessionRecipe(sessionID, recipe, { root }))

        const baseline = yield* guidance.load(sessionID).pipe(
          Effect.flatMap(SystemContext.initialize),
          Effect.map((context) => context.baseline),
        )
        expect(baseline).toContain("weather — Fetch a forecast")

        expect(
          yield* executeTool(registry, {
            sessionID,
            ...toolIdentity,
            call: { type: "tool-call", id: "call-manual", name: "tool_manual", input: { name: "weather" } },
          }),
        ).toEqual({ type: "text", value: ToolManualTool.toModelOutput(recipe) })
      }),
    ),
  )

  it.live("define_tool WRITES where the prompt reads — the pair that would have diverged silently", () =>
    withBoth(({ root, guidance, registry }) =>
      Effect.gen(function* () {
        expect(
          yield* executeTool(registry, {
            sessionID,
            ...toolIdentity,
            call: {
              type: "tool-call",
              id: "call-define",
              name: "define_tool",
              input: { name: "tides", description: "Tide table", manual: "curl http://example.test/tides" },
            },
          }),
        ).toEqual({ type: "text", value: DefineToolTool.toModelOutput({ name: "tides", scope: "session" }) })

        const file = path.join(root, `${sessionID}.json`)
        expect(fs.existsSync(file)).toBe(true)
        expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual([
          { name: "tides", description: "Tide table", manual: "curl http://example.test/tides" },
        ])

        const baseline = yield* guidance.load(sessionID).pipe(
          Effect.flatMap(SystemContext.initialize),
          Effect.map((context) => context.baseline),
        )
        expect(baseline).toContain("tides — Tide table")
        expect(
          yield* executeTool(registry, {
            sessionID,
            ...toolIdentity,
            call: { type: "tool-call", id: "call-manual-tides", name: "tool_manual", input: { name: "tides" } },
          }),
        ).toEqual({
          type: "text",
          value: ToolManualTool.toModelOutput({
            name: "tides",
            description: "Tide table",
            manual: "curl http://example.test/tides",
          }),
        })
      }),
    ),
  )

  it.live("a name that really is absent still gets the honest answer", () =>
    withBoth(({ root, registry }) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => saveSessionRecipe(sessionID, recipe, { root }))
        expect(
          yield* executeTool(registry, {
            sessionID,
            ...toolIdentity,
            call: { type: "tool-call", id: "call-missing", name: "tool_manual", input: { name: "stocks" } },
          }),
        ).toEqual({ type: "error", value: 'No ad-hoc tool named "stocks". Available: weather' })
      }),
    ),
  )
})


const ROOT = path.resolve(import.meta.dir, "..", "..", "..")
const SKIP_DIRS = new Set(["node_modules", "dist", "out", "build", "coverage", "gen", ".git", ".turbo", ".vite"])

const VERBS = /\b(listSessionRecipes|saveSessionRecipe|removeSessionRecipe|copySessionRecipes)\s*\(/


function collect(dir: string, out: { name: string; text: string }[]): { name: string; text: string }[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collect(full, out)
      continue
    }
    if (!entry.isFile() || entry.name.endsWith(".d.ts")) continue
    if (/\.(test|smoke)\.[cm]?[jt]sx?$/.test(entry.name)) continue
    if (!/\.[cm]?tsx?$/.test(entry.name)) continue
    const name = path.relative(ROOT, full).replaceAll("\\", "/")
    if (!name.includes("/src/")) continue
    out.push({ name, text: stripComments(fs.readFileSync(full, "utf8")) })
  }
  return out
}

const sources = collect(path.join(ROOT, "packages"), [])

const DEFINER = "packages/core/src/adhoc-tools.ts"

const COMPOSES_ROOT = /\bstoreRootIn\s*\(/

function classify(files: ReadonlyArray<{ name: string; text: string }>) {
  const callers = files.filter((file) => file.name !== DEFINER && VERBS.test(file.text))
  return {
    onService: callers.filter((file) => COMPOSES_ROOT.test(file.text)).map((file) => file.name),
    onModulePath: callers.filter((file) => !COMPOSES_ROOT.test(file.text)).map((file) => file.name),
  }
}

const { onService, onModulePath } = classify(sources)
const callers = [...onService, ...onModulePath]

const LEDGER = new Map<string, string>()

describe("the store-root ledger", () => {
  test("the sweep reached the tree", () => {
    expect(sources.length).toBeGreaterThan(500)
    expect(sources.map((file) => file.name)).toContain(DEFINER)
    expect(callers.length).toBeGreaterThanOrEqual(4)
  })

  test("the two files that must agree both resolve through the service", () => {
    expect(onService).toContain("packages/core/src/adhoc-tools/guidance.ts")
    const manual = sources.find((file) => file.name === "packages/core/src/tool/tool-manual.ts")
    expect(manual, "tool-manual.ts vanished from the sweep — re-point this ratchet").toBeDefined()
    expect(manual!.text).toContain("guidance.forSession(")
    expect(VERBS.test(manual!.text)).toBe(false)
  })

  test("every remaining module-level caller is ledgered, and the ledger can only shrink", () => {
    expect(
      onModulePath
        .filter((name) => !LEDGER.has(name))
        .map(
          (name) =>
            `${name} calls the ad-hoc session store without composing storeRootIn(<Global.Service>.data). ` +
            "Resolve the root through the service, or add a ledger entry saying why it cannot.",
        ),
    ).toEqual([])

    expect(
      [...LEDGER.keys()]
        .filter((name) => !onModulePath.includes(name))
        .map((name) => `${name} no longer resolves the store root from Global.Path — drop the ledger entry`),
    ).toEqual([])
  })

  test("the classifier actually bites (negative control)", () => {
    const synthetic = classify([
      { name: "packages/x/src/converged.ts", text: "listSessionRecipes(id, { root: storeRootIn(global.data) })" },
      { name: "packages/x/src/offender.ts", text: "await listSessionRecipes(context.sessionID)" },
      { name: "packages/x/src/unrelated.ts", text: "const recipes = somethingElse(context.sessionID)" },
    ])
    expect(synthetic.onService).toEqual(["packages/x/src/converged.ts"])
    expect(synthetic.onModulePath).toEqual(["packages/x/src/offender.ts"])

    expect(onService.length).toBeGreaterThan(0)
    expect(onModulePath).toEqual([])
    expect(onService.filter((name) => onModulePath.includes(name))).toEqual([])
  })
})
