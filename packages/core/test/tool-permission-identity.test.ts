import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { ApplicationTools } from "@novaclaw/core/tool/application-tools"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { Tool } from "@novaclaw/core/tool/tool"
import { Cause, Effect, Exit, JsonSchema, Layer, Option, Schema } from "effect"
import { testEffect } from "./lib/effect"
import { bypassedPolicyGate, toolDefinitions } from "./lib/tool"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { stripComments } from "./lib/source-scan"


const outputStore = Layer.mock(ToolOutputStore.Service, {
  bound: (input) => Effect.succeed({ output: input.output, outputPaths: [] }),
})
const it = testEffect(
  AppNodeBuilder.build(ToolRegistry.node, [
    [ToolOutputStore.node, outputStore],
    [ToolPolicyGate.node, bypassedPolicyGate],
  ]),
)
const itApplications = testEffect(AppNodeBuilder.build(ApplicationTools.node))

const echo = () =>
  Tool.make({
    description: "Echo",
    input: Schema.Struct({}),
    output: Schema.Struct({ ok: Schema.Boolean }),
    execute: () => Effect.succeed({ ok: true }),
  })

const external = () =>
  Tool.makeExternal({
    description: "Echo",
    inputSchema: { type: "object" } as JsonSchema.JsonSchema,
    execute: () => Effect.succeed({ structured: null, content: [] }),
  })

const deny = (action: string) => [{ action, resource: "*", effect: "deny" as const }]

describe("the name fallback IS the gate", () => {
  it.effect("an UNDECLARED tool is withdrawn by a rule naming the name it was registered under", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const advertised = (rules?: Parameters<ToolRegistry.Interface["materialize"]>[0]) =>
        toolDefinitions(registry, rules).pipe(Effect.map((definitions) => definitions.map((one) => one.name)))
      yield* registry.register({ write: echo() })

      expect(yield* advertised()).toContain("write")
      expect(yield* advertised(deny("write"))).not.toContain("write")
      expect(yield* advertised(deny("edit"))).toContain("write")
    }),
  )

  it.effect("declaring your OWN name is REFUSED by the registry, by name and with a reason", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const advertised = (rules?: Parameters<ToolRegistry.Interface["materialize"]>[0]) =>
        toolDefinitions(registry, rules).pipe(Effect.map((definitions) => definitions.map((one) => one.name)))

      const exit = yield* registry.register({ write: Tool.withPermission(echo(), "write") }).pipe(Effect.exit)
      expect(Exit.isFailure(exit), "registering a tool that declares its own name must be REFUSED").toBe(true)
      const error = Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

      expect(error).toBeInstanceOf(Tool.RegistrationError)
      expect(error?.name).toBe("write")
      expect(error?.message).toContain("no-op")
      expect(error?.message).toContain("Tool.withPermission")
      expect(yield* advertised()).toEqual([])
    }),
  )

  it.effect("a refused entry takes its whole batch with it — no half-landed registration", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const advertised = (rules?: Parameters<ToolRegistry.Interface["materialize"]>[0]) =>
        toolDefinitions(registry, rules).pipe(Effect.map((definitions) => definitions.map((one) => one.name)))

      const exit = yield* registry
        .register({ read: echo(), edit: Tool.withPermission(echo(), "edit") })
        .pipe(Effect.exit)
      expect(Exit.isFailure(exit), "a batch holding a self-declaration must be REFUSED whole").toBe(true)
      expect(
        Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined,
      ).toBeInstanceOf(Tool.RegistrationError)
      expect(yield* advertised()).toEqual([])
    }),
  )

  itApplications.effect("the OTHER registration seam refuses it too — ApplicationTools.register", () =>
    Effect.gen(function* () {
      const applications = yield* ApplicationTools.Service

      const exit = yield* applications.register({ write: Tool.withPermission(echo(), "write") }).pipe(Effect.exit)
      expect(Exit.isFailure(exit), "ApplicationTools must refuse a self-declaration like the registry does").toBe(true)
      expect(
        Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined,
      ).toBeInstanceOf(Tool.RegistrationError)
      expect(applications.entries().size, "a refused registration must not land").toBe(0)

      yield* applications.register({ apply_patch: Tool.withPermission(echo(), "edit") })
      expect([...applications.entries().keys()]).toEqual(["apply_patch"])
    }),
  )

  it.effect("a REMAP is the only thing withPermission buys: apply_patch answers to `edit`", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const advertised = (rules?: Parameters<ToolRegistry.Interface["materialize"]>[0]) =>
        toolDefinitions(registry, rules).pipe(Effect.map((definitions) => definitions.map((one) => one.name)))
      yield* registry.register({ apply_patch: Tool.withPermission(echo(), "edit") })

      expect(yield* advertised(deny("edit"))).not.toContain("apply_patch")
      expect(yield* advertised(deny("apply_patch"))).toContain("apply_patch")
    }),
  )

  it.effect("a DYNAMIC tool (MCP / plugin) is withdrawn by its advertised name, and by no shared action", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const advertised = (rules?: Parameters<ToolRegistry.Interface["materialize"]>[0]) =>
        toolDefinitions(registry, rules).pipe(Effect.map((definitions) => definitions.map((one) => one.name)))
      yield* registry.register({ searxng_search: external() })

      expect(yield* advertised()).toContain("searxng_search")
      expect(yield* advertised(deny("searxng_search"))).not.toContain("searxng_search")
      expect(yield* advertised(deny("mcp"))).toContain("searxng_search")
    }),
  )

  test("Tool.permission answers the same for both forms — which is WHY the registry refuses one", () => {
    for (const name of ["write", "spawn", "quality_provision", "register-app"]) {
      expect(Tool.permission(echo(), name)).toBe(name)
      expect(Tool.permission(Tool.withPermission(echo(), name), name)).toBe(name)
    }
    expect(Tool.permission(Tool.withPermission(echo(), "edit"), "apply_patch")).toBe("edit")
    for (const name of ["searxng_search", "playwright_click", "mcp"])
      expect(Tool.permission(external(), name)).toBe(name)
  })

  test("Tool.declaredPermission is the ONE reader that can tell the two apart", () => {
    expect(Tool.declaredPermission(echo())).toBeUndefined()
    expect(Tool.declaredPermission(external())).toBeUndefined()
    expect(Tool.declaredPermission(Tool.withPermission(echo(), "write"))).toBe("write")
    expect(Tool.declaredPermission(Tool.withPermission(echo(), "edit"))).toBe("edit")
    const undecorated = echo()
    Tool.withPermission(undecorated, "explore")
    expect(Tool.declaredPermission(undecorated)).toBeUndefined()
  })
})


const ROOT = path.resolve(import.meta.dir, "..", "..", "..")

const SKIP_DIRS = new Set(["node_modules", "dist", "out", "build", "coverage", "gen", ".git", ".turbo", ".vite"])
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"]

interface Source {
  readonly name: string
  readonly text: string
}


function collect(dir: string, out: Source[]): Source[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      collect(full, out)
      continue
    }
    if (!entry.isFile()) continue
    if (entry.name.endsWith(".d.ts")) continue
    if (/\.(test|smoke)\.[cm]?[jt]sx?$/.test(entry.name)) continue
    if (!EXTENSIONS.some((ext) => entry.name.endsWith(ext))) continue
    const name = path.relative(ROOT, full).replaceAll("\\", "/")
    if (!name.includes("/src/")) continue
    out.push({ name, text: stripComments(fs.readFileSync(full, "utf8")) })
  }
  return out
}

const sources = collect(path.join(ROOT, "packages"), [])

interface Site {
  readonly file: string
  readonly line: number
  readonly key: string
  readonly permission: string | undefined
}

const OPENS = /^(\s*)(?:\[\s*([A-Za-z_$][\w$]*)\s*\]|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:\s*(?:Tool\.)?withPermission\(/
const INLINE = /,\s*("(?:[^"\\]|\\.)*"|[A-Za-z_$][\w$]*)\s*\)\s*,?\s*$/

const resolve = (expression: string, text: string): string | undefined => {
  const literal = expression.match(/^"((?:[^"\\]|\\.)*)"$/)
  if (literal) return literal[1]
  if (!/^[A-Za-z_$][\w$]*$/.test(expression)) return undefined
  const declared = text.match(new RegExp(`\\bconst\\s+${expression}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`))
  return declared?.[1]
}

function sitesIn(source: Source): Site[] {
  const lines = source.text.split("\n")
  const found: Site[] = []
  for (let n = 0; n < lines.length; n++) {
    const open = lines[n]!.match(OPENS)
    if (!open) continue
    const key = open[2] ?? open[3] ?? open[4]!
    const inline = lines[n]!.match(INLINE)
    let permission: string | undefined
    if (inline) permission = inline[1]
    else {
      const indent = open[1]!
      const close = lines.findIndex((line, index) => index > n && (line === `${indent})` || line === `${indent}),`))
      if (close > n + 1) permission = lines[close - 1]!.trim().replace(/,$/, "")
    }
    found.push({
      file: source.name,
      line: n + 1,
      key: resolve(key, source.text) ?? key,
      permission: permission === undefined ? undefined : (resolve(permission, source.text) ?? undefined),
    })
  }
  return found
}

const parsed = sources.map((source) => ({ source, found: sitesIn(source) }))
const sites = parsed.flatMap((entry) => entry.found)

const MAKE_EXTERNAL_OPTION = /^ {2}readonly ([A-Za-z_$][\w$]*)\??:/
function makeExternalOptions(text: string): string[] | undefined {
  const lines = text.split("\n")
  const open = lines.findIndex((line) => line.startsWith("export function makeExternal(config: {"))
  if (open < 0) return undefined
  const close = lines.findIndex((line, index) => index > open && line.startsWith("}): AnyTool {"))
  if (close < 0) return undefined
  return lines.slice(open + 1, close).flatMap((line) => {
    const match = line.match(MAKE_EXTERNAL_OPTION)
    return match ? [match[1]!] : []
  })
}

const unaccounted = parsed
  .map(({ source, found }) => ({
    file: source.name,
    surplus: (source.text.match(/\bwithPermission\(/g)?.length ?? 0) - found.length,
  }))
  .filter((entry) => entry.surplus > 0)

const LEDGER = new Map<string, string>([
  [
    "packages/core/src/tool/apply-patch.ts",
    "THE remap. Registered as `apply_patch`, it answers to `edit` — the same action its own " +
      '`permission.assert({ action: "edit" })` spends. Without it the horizon filter and the ' +
      "execution gate would disagree: a `deny edit/*` rule would refuse every patch while the tool " +
      "went on being advertised, i.e. a horizon the model cannot act on.",
  ],
  [
    "packages/core/src/tool/glob.ts",
    "Registered as `glob`, it answers to `explore` — the action its own `permission.assert` spends. " +
      "Listing and searching are ONE grant class, so one rule must reach both search tools. Added " +
      '2026-07-30: without it `explore: "deny"` refused every search while both tools stayed ' +
      'advertised, and `glob: "deny"` withdrew glob while grep went on working.',
  ],
  [
    "packages/core/src/tool/grep.ts",
    "The other half of the pair above, and the sharper end — grep returns matching LINES, i.e. real " +
      "file content. Registered as `grep`, it answers to `explore` so that the same single rule " +
      "governs its horizon and its execution.",
  ],
])

describe("no withPermission call is the identity", () => {
  test("the sweep actually reached the tree", () => {
    expect(sources.length).toBeGreaterThan(500)
    expect(sources.map((source) => source.name)).toContain("packages/core/src/tool/apply-patch.ts")
    expect(sources.map((source) => source.name)).toContain("packages/core/src/tool/write.ts")
  })

  test("the identity reader actually bites (negative control)", () => {
    const offender: Source = {
      name: "packages/core/src/tool/write.ts",
      text: ["yield* tools.register({", '  write: Tool.withPermission(tool, "write"),', "})"].join("\n"),
    }
    expect(sitesIn(offender)).toEqual([{ file: offender.name, line: 2, key: "write", permission: "write" }])
    expect(sitesIn(offender).filter((site) => site.permission === site.key)).toHaveLength(1)

    const remap: Source = {
      name: "packages/core/src/tool/apply-patch.ts",
      text: '  apply_patch: Tool.withPermission(tool, "edit"),',
    }
    expect(sitesIn(remap)).toEqual([{ file: remap.name, line: 1, key: "apply_patch", permission: "edit" }])
    expect(sitesIn(remap).filter((site) => site.permission === site.key)).toEqual([])
  })

  test("every call site is readable, and none passes the tool's own registered name", () => {
    expect(
      unaccounted.map(
        (entry) =>
          `${entry.file} — ${entry.surplus} withPermission call(s) the guard could not read. Write it as ` +
          `\`[name]: Tool.withPermission(tool, "action")\` in the register() call, or teach the guard.`,
      ),
    ).toEqual([])

    const unreadable = sites.filter((site) => site.permission === undefined)
    expect(unreadable.map((site) => `${site.file}:${site.line} — teach the guard this call's shape`)).toEqual([])

    const identity = sites.filter((site) => site.permission === site.key)
    expect(
      identity.map(
        (site) =>
          `${site.file}:${site.line} — withPermission(…, "${site.permission}") on a tool registered as ` +
          `"${site.key}" is a no-op: Tool.permission already falls back to the registered name. Delete the wrap. ` +
          `(ToolRegistry.register refuses this at runtime too — this arm catches it in a file whose ` +
          `registration may never run, and reports the file and line instead of a stack.)`,
      ),
    ).toEqual([])
  })

  test("the ledger and the tree agree, and the ledger can only shrink", () => {
    const byFile = new Map<string, Site[]>()
    for (const site of sites) byFile.set(site.file, [...(byFile.get(site.file) ?? []), site])

    expect(
      [...byFile.keys()]
        .filter((file) => !LEDGER.has(file))
        .map((file) => `${file} declares a permission action but is not in the ledger — add it with a reason`),
    ).toEqual([])

    expect(
      [...LEDGER.keys()]
        .filter((file) => !byFile.has(file))
        .map((file) => `${file} no longer declares a permission action — drop the ledger entry`),
    ).toEqual([])
  })

  test("apply_patch's remap is still the `edit` action", () => {
    expect(sites.filter((site) => site.file === "packages/core/src/tool/apply-patch.ts")).toEqual([
      {
        file: "packages/core/src/tool/apply-patch.ts",
        line: expect.any(Number),
        key: "apply_patch",
        permission: "edit",
      },
    ])
  })

  test.each([
    ["packages/core/src/tool/glob.ts", "glob"],
    ["packages/core/src/tool/grep.ts", "grep"],
  ])("%s's remap is still the `explore` action", (file, key) => {
    expect(sites.filter((site) => site.file === file)).toEqual([
      { file, line: expect.any(Number), key, permission: "explore" },
    ])
  })
})

describe("makeExternal declares nothing", () => {
  test("`makeExternal` declares no second permission surface", () => {
    const source = sources.find((one) => one.name === "packages/core/src/tool/tool.ts")
    expect(source, "packages/core/src/tool/tool.ts was not in the sweep").toBeDefined()
    const options = makeExternalOptions(source!.text)
    expect(options).toEqual(["sideEffect", "description", "inputSchema", "outputSchema", "execute"])
    expect(options).not.toContain("permission")
  })

  test("the makeExternal reader actually bites (negative control)", () => {
    const before = [
      "export function makeExternal(config: {",
      "  readonly description: string",
      "  readonly inputSchema: JsonSchema.JsonSchema",
      "  readonly outputSchema?: JsonSchema.JsonSchema",
      "  readonly permission?: string",
      "  readonly execute: (",
      "    input: unknown,",
      "    context: Context,",
      "  ) => Effect.Effect<{ readonly structured: unknown; readonly content: ReadonlyArray<Content> }, ToolFailure>",
      "}): AnyTool {",
    ].join("\n")
    expect(makeExternalOptions(before)).toEqual(["description", "inputSchema", "outputSchema", "permission", "execute"])
    expect(makeExternalOptions(before)).not.toContain("structured")
    expect(makeExternalOptions("export function make(config: {\n  readonly description: string\n}) {}")).toBeUndefined()
  })
})
