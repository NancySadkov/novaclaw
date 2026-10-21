import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


const PKG = path.resolve(import.meta.dir, "..", "..")
const ROOT = path.resolve(PKG, "..", "..")

const WORKSPACE_SRC = path.join(PKG, "src", "control-plane", "workspace.ts")
const FIXTURE = path.join(PKG, "test", "fixture", "workspace.ts")
const LAYER_NODE = path.join(ROOT, "packages", "core", "src", "effect", "layer-node.ts")
const TEST_TREE = path.join(PKG, "test")

const SELF = "packages/novaclaw/test/control-plane/workspace-layer-mirrors.test.ts"


function blankComments(text: string): string {
  const out = text.split("")
  let i = 0
  while (i < text.length) {
    const char = text.charAt(i)
    if (char === '"' || char === "'" || char === "`") {
      i++
      while (i < text.length) {
        if (text.charAt(i) === "\\") {
          i += 2
          continue
        }
        if (text.charAt(i) === char) {
          i++
          break
        }
        i++
      }
      continue
    }
    if (char === "/" && text.charAt(i + 1) === "/") {
      while (i < text.length && text.charAt(i) !== "\n") {
        out[i] = " "
        i++
      }
      continue
    }
    if (char === "/" && text.charAt(i + 1) === "*") {
      const end = text.indexOf("*/", i + 2)
      const stop = end === -1 ? text.length : end + 2
      for (let j = i; j < stop; j++) if (out[j] !== "\n") out[j] = " "
      i = stop
      continue
    }
    i++
  }
  return out.join("")
}

const read = (file: string) => blankComments(fs.readFileSync(file, "utf8"))

function declarationBody(text: string, header: string): string {
  const start = text.indexOf(header)
  if (start === -1) return ""
  const rest = text.slice(start + header.length)
  const end = rest.search(/\n(?:export )?(?:const|function|class|type|interface) /)
  return end === -1 ? rest : rest.slice(0, end)
}

function closingParen(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const char = text.charAt(i)
    if (char === "(") depth++
    else if (char === ")" && --depth === 0) return i
  }
  return -1
}

function provideArguments(text: string): string[] {
  const marker = "Layer.provide("
  const out: string[] = []
  let cursor = 0
  for (let at = text.indexOf(marker); at !== -1; at = text.indexOf(marker, at + 1)) {
    if (at < cursor) continue
    const open = at + marker.length - 1
    const close = closingParen(text, open)
    if (close === -1) continue
    out.push(text.slice(open + 1, close))
    cursor = close
  }
  return out
}

function withoutPipes(text: string): string {
  let out = text
  for (;;) {
    const at = out.indexOf(".pipe(")
    if (at === -1) return out
    const close = closingParen(out, at + ".pipe".length)
    if (close === -1) return out.slice(0, at)
    out = out.slice(0, at) + out.slice(close + 1)
  }
}

const LAYER_TOKEN = /\b([A-Z][\w$]*)\.(?:defaultLayer|noopLayer|layer|appLayer)\b/g

function providersIn(slice: string): string[] {
  return provideArguments(slice).flatMap((argument) =>
    [...withoutPipes(argument).matchAll(LAYER_TOKEN)].map((match) => match[1]!),
  )
}

const PROLOGUE_ACQUIRE = /^ {4}const (?:\{[^}\n]*\}|[\w$]+) = yield\* ([A-Z][\w$]*(?:\.[A-Za-z][\w$]*)+)[ \t]*$/gm

const acquiredIn = (slice: string) => [...slice.matchAll(PROLOGUE_ACQUIRE)].map((match) => match[1]!)


const REQUIREMENTS: ReadonlyArray<{
  readonly tag: string
  readonly provider: string
  readonly node: string
}> = [
  { tag: "Auth.Service", provider: "Auth", node: "Auth.node" },
  { tag: "HttpClient.HttpClient", provider: "FetchHttpClient", node: "httpClient" },
  { tag: "EventV2Bridge.Service", provider: "EventV2Bridge", node: "EventV2Bridge.node" },
  { tag: "Vcs.Service", provider: "Vcs", node: "Vcs.node" },
  { tag: "RuntimeFlags.Service", provider: "RuntimeFlags", node: "RuntimeFlags.node" },
  { tag: "FSUtil.Service", provider: "FSUtil", node: "FSUtil.node" },
  {
    tag: "SessionExecution.Service",
    provider: "SessionExecution",
    node: "LayerNode.external(SessionExecution.Service)",
  },
  { tag: "SessionScheduler.Service", provider: "SessionScheduler", node: "SessionScheduler.node" },
  { tag: "Database.Service", provider: "Database", node: "Database.node" },
]

const EXPECTED_TAGS = REQUIREMENTS.map((entry) => entry.tag)
const EXPECTED_PROVIDERS = new Set(REQUIREMENTS.map((entry) => entry.provider))

const workspaceSource = read(WORKSPACE_SRC)
const layerBody = declarationBody(workspaceSource, "export const layer = Layer.effect(")
const defaultLayerBody = declarationBody(workspaceSource, "export const defaultLayer = layer.pipe(")
const nodeBody = declarationBody(workspaceSource, "export const node = LayerNode.make(")
const acquired = acquiredIn(layerBody)

const MIRRORS: ReadonlyArray<{ readonly name: string; readonly slice: string; readonly caught: string }> = [
  {
    name: "Workspace.defaultLayer (src/control-plane/workspace.ts)",
    slice: defaultLayerBody,
    caught: "only indirectly, when its consumer src/effect/app-runtime.ts fails to typecheck",
  },
  {
    name: "workspaceLayerWithRuntimeFlags (test/fixture/workspace.ts)",
    slice: read(FIXTURE),
    caught: "NOT AT COMPILE TIME — this list fails at runtime with `Service not found`",
  },
]


const testFiles = (() => {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(full)
        continue
      }
      if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) found.push(full)
    }
  }
  walk(TEST_TREE)
  return found.map((file) => ({
    name: path.relative(ROOT, file).replaceAll("\\", "/"),
    text: read(file),
  }))
})()

describe("the sweep", () => {
  test("actually found the sources it reasons about", () => {
    expect(workspaceSource.length).toBeGreaterThan(10_000)
    expect(layerBody.length, "`export const layer = Layer.effect(` not found in workspace.ts").toBeGreaterThan(5_000)
    expect(defaultLayerBody.length, "`export const defaultLayer = layer.pipe(` not found").toBeGreaterThan(100)
    expect(nodeBody.length, "`export const node = LayerNode.make(` not found").toBeGreaterThan(50)
    expect(testFiles.length, "the test-tree walk found nothing").toBeGreaterThan(100)
    expect(testFiles.map((file) => file.name)).toContain("packages/novaclaw/test/fixture/workspace.ts")
    for (const mirror of MIRRORS) expect(mirror.slice.length, `${mirror.name} is empty`).toBeGreaterThan(100)
  })

  test("the prologue this table was written against", () => {
    expect(acquired).toEqual(EXPECTED_TAGS)
  })
})

describe("every hand-maintained mirror covers every requirement", () => {
  for (const mirror of MIRRORS) {
    test(`${mirror.name} provides all ${REQUIREMENTS.length} — missing ones are caught ${mirror.caught}`, () => {
      const provided = new Set(providersIn(mirror.slice))
      const missing = REQUIREMENTS.filter((entry) => !provided.has(entry.provider)).map(
        (entry) => `${entry.tag} (provide ${entry.provider})`,
      )
      expect(missing).toEqual([])
    })

    test(`${mirror.name} carries no provide that is not a requirement`, () => {
      const extra = [...new Set(providersIn(mirror.slice))].filter((name) => !EXPECTED_PROVIDERS.has(name)).sort()
      expect(extra).toEqual([])
    })
  }
})

describe("only one hand assembly of Workspace.layer exists", () => {
  test("every suite that needs it goes through test/fixture/workspace.ts", () => {
    const assemblers = testFiles
      .filter((file) => file.name !== SELF)
      .filter((file) => /\bWorkspace\.layer\b/.test(file.text))
      .map((file) => file.name)
      .sort()
    expect(assemblers).toEqual(["packages/novaclaw/test/fixture/workspace.ts"])
  })

  test("the fixture builds Workspace.layer, not defaultLayer — otherwise this guard is pointless", () => {
    const fixture = MIRRORS.find((mirror) => mirror.name.includes("test/fixture"))!
    expect(fixture.slice).toContain("Workspace.layer.pipe(")
  })
})

describe("the compile-time guard on Workspace.node", () => {
  const layerNode = read(LAYER_NODE)

  test("layer-node.ts still rejects a deps list with a gap", () => {
    expect(layerNode).toContain("readonly deps: Items & CheckDependencies<Implementation, NoInfer<Items>>")
    expect(layerNode).toContain('{ readonly "Missing dependencies": Missing<Layer.Services<Implementation>')
  })

  test("its deps list agrees with the requirement table", () => {
    const deps = nodeBody.slice(nodeBody.indexOf("deps: ["))
    const listed = deps
      .slice(deps.indexOf("[") + 1, deps.indexOf("]"))
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
    expect(listed.sort()).toEqual(REQUIREMENTS.map((entry) => entry.node).sort())
  })
})

describe("workspace session removal authority", () => {
  test("passes execution interruption and scheduler eviction into the core removal primitive", () => {
    const removal = declarationBody(workspaceSource, 'const remove = Effect.fn("Workspace.remove")')
    expect(removal.length).toBeGreaterThan(1_000)
    expect(removal).toContain("interrupt: (id) => Effect.uninterruptible(execution.interrupt(id))")
    expect(removal).toContain(`evict: (id) => scheduler.evict(id, "stopped")`)
    expect(removal.indexOf("interrupt:")).toBeLessThan(removal.indexOf("evict:"))
  })
})


describe("the matchers actually bite", () => {
  const prologue = [
    "  Service,",
    "  Effect.gen(function* () {",
    "    const auth = yield* Auth.Service",
    "    const http = yield* HttpClient.HttpClient",
    "    const { db } = yield* Database.Service",
    "    const ninth = yield* Something.Service",
    "    const syncFibers = yield* FiberMap.make<WorkspaceV2.ID, void, SyncLoopError>()",
    "    const inner = Effect.gen(function* () {",
    "      const store = yield* InstanceStore.Service",
    "    })",
    "  }),",
  ].join("\n")

  test("a ninth requirement is seen; a call, a nested yield and a comment are not", () => {
    expect(acquiredIn(prologue)).toEqual([
      "Auth.Service",
      "HttpClient.HttpClient",
      "Database.Service",
      "Something.Service",
    ])
    expect(acquiredIn(prologue)).not.toContain("FiberMap.make")
    expect(acquiredIn(prologue)).not.toContain("InstanceStore.Service")
    expect(acquiredIn(blankComments("    // const ghost = yield* Ghost.Service\n"))).toEqual([])
  })

  test("the provide extractor reads the head of a pipe and ignores what is nested inside it", () => {
    expect(providersIn("x.pipe(Layer.provide(Auth.defaultLayer), Layer.provide(FetchHttpClient.layer))")).toEqual([
      "Auth",
      "FetchHttpClient",
    ])
    expect(providersIn("Layer.provide(RuntimeFlags.layer({ experimentalWorkspaces: true }))")).toEqual(["RuntimeFlags"])
    expect(providersIn("Layer.provide(InstanceStore.defaultLayer.pipe(Layer.provide(noopBootstrapLayer)))")).toEqual([
      "InstanceStore",
    ])
    expect(providersIn("Layer.provide([Config.defaultLayer, Format.defaultLayer])")).toEqual(["Config", "Format"])
    expect(providersIn("Layer.mergeAll(Auth.defaultLayer, Database.defaultLayer)")).toEqual([])
  })

  test("missing and extra are both reachable, on synthetic lists", () => {
    const short = "Layer.provide(Auth.defaultLayer)"
    const providedShort = new Set(providersIn(short))
    expect(REQUIREMENTS.filter((entry) => !providedShort.has(entry.provider)).map((entry) => entry.provider)).toEqual(
      REQUIREMENTS.filter((entry) => entry.provider !== "Auth").map((entry) => entry.provider),
    )

    const stale = "Layer.provide(InstanceStore.defaultLayer)Layer.provide(InstanceBootstrap.defaultLayer)"
    expect([...new Set(providersIn(stale))].filter((name) => !EXPECTED_PROVIDERS.has(name)).sort()).toEqual([
      "InstanceBootstrap",
      "InstanceStore",
    ])
  })
})
