import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseJSONC } from "./utils/jsonc"


const PACKAGES_DIR = resolve(import.meta.dir, "..", "..")
const REPO_ROOT = resolve(PACKAGES_DIR, "..")

function workspacePackages(): Record<string, string> {
  const found: Record<string, string> = {}
  for (const entry of readdirSync(PACKAGES_DIR)) {
    const dir = join(PACKAGES_DIR, entry)
    if (!statSync(dir).isDirectory()) continue
    if (existsSync(join(dir, "package.json"))) found[entry] = dir
    else if (existsSync(join(dir, "js", "package.json"))) found[entry] = join(dir, "js")
  }
  return found
}

const KEPT_WITHOUT_IMPORTS: Record<string, Record<string, string>> = {
  app: {
    tailwindcss:
      'zero imports and probably redundant (@tailwindcss/vite pins tailwindcss@4.1.11 itself, and the only CSS `@import "tailwindcss/*"` lives in packages/ui). NOT removed: unprovable without a real `vite build`. Verify, then delete this line and the dependency.',
  },
  ui: {
    "motion-utils":
      "zero DIRECT imports, but this top-level pin is what resolves motion-dom's `^12.29.2` to 12.29.2. Drop it and the transitive floats to the newest 12.x.",
  },
  desktop: {
    "@lydell/node-pty":
      "The copied Node server runtime leaves this native terminal module external. Electron resolves it from the desktop installation when a terminal opens.",
    "jsonc-parser":
      "zero imports in this package, but `packages/novaclaw/script/build-node.ts` leaves it EXTERNAL in the sidecar bundle (its Node entry is UMD and cannot be inlined), and the desktop copies those chunks into `out/main/chunks`. The packaged app resolves it from THIS manifest's node_modules; drop it and the sidecar dies at load in the packaged app only.",
  },
  novaclaw: {
    "@ff-labs/fff-bun":
      "never imported: `script/build.ts` reads THIS manifest's version to `bun install --os=* --cpu=*` every platform's `fff` binary before compiling the CLI. The declaration is the build's version source.",
  },
}

const KEPT_EVERYWHERE: Record<string, string> = {
  typescript:
    "the TypeScript language service. Where nothing imports it and no script runs `tsc` (typechecking goes through `script/tsgo.ts` → @typescript/native-preview) it is NOT verified removable; it is kept as the `typescript` peer that editors and vite/electron-vite resolve from the nearest manifest. Prove one package builds and typechecks without it, then delete it there.",
  "@typescript/native-preview":
    "toolchain binary (tsgo) behind every package's `typecheck` script. The script is the shared `script/tsgo.ts`, which resolves the binary from the ROOT node_modules — so the per-package pin is the convention that keeps each manifest honest about its own toolchain, not a resolution need. Kept on purpose; do not add a per-package reason.",
}

const KNOWN_UNDECLARED: Record<string, string[]> = {
  app: [],
  ui: [],
  "session-ui": [],
  // 2026-09-03, on extending the ledger to the whole tree: core's `plugin/variant.ts` imported the
  // sdk's generated types and `script/migration.ts` dynamic-imported `prettier`, both resolving
  // only through workspace hoisting. Both are now DECLARED in core, so nothing is pinned here.
}

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  ".ts-dist",
  ".turbo",
  ".git",
  "playwright-report",
  "test-results",
  "build",
  "target",
])
const SOURCE_EXT = /\.(?:m|c)?[jt]sx?$|\.css$/

const NODE_BUILTINS = new Set([
  "assert",
  "async_hooks",
  "buffer",
  "child_process",
  "cluster",
  "constants",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "events",
  "fs",
  "http",
  "http2",
  "https",
  "inspector",
  "module",
  "net",
  "os",
  "path",
  "perf_hooks",
  "process",
  "querystring",
  "readline",
  "repl",
  "stream",
  "string_decoder",
  "timers",
  "tls",
  "tty",
  "url",
  "util",
  "v8",
  "vm",
  "worker_threads",
  "zlib",
])

const SPECIFIER_PATTERNS: RegExp[] = [
  /^[ \t]*import\s+(?:type\s+)?[^'";]*?from\s*["']([^"']+)["']/gm,
  /^[ \t]*export\s+(?:type\s+)?(?:\*|\{)[^'";]*?from\s*["']([^"']+)["']/gm,
  /^[ \t]*import\s*["']([^"']+)["']/gm,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /(?<![.\w$])require\s*\(\s*["']([^"']+)["']\s*\)/g,
  /^[ 	]*@import\s+(?:url\()?["']([^"']+)["']/gm,
  /<reference\s+types\s*=\s*["']([^"']+)["']/g,
]

function stripCommentLines(text: string): string {
  return text.replace(/^[ \t]*(?:\/\/|\/\*|\*).*$/gm, "")
}

function packageNameOf(specifier: string): string | undefined {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("@/")) return undefined
  if (specifier.startsWith("#")) return undefined
  const bare = specifier.split("?")[0]!
  if (bare.startsWith("node:") || bare.startsWith("bun:")) return undefined
  if (/\.(?:m|c)?tsx?$/.test(bare)) return undefined
  const parts = bare.split("/")
  if (bare.startsWith("@")) return parts.length < 2 ? undefined : `${parts[0]}/${parts[1]}`
  return parts[0]
}

const SKIP_FILES = new Set(["renderer-dependency-ledger.test.ts", "zero-runtime-dependencies.test.ts"])

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry) || SKIP_FILES.has(entry)) continue
    const full = join(dir, entry)
    if (full === join(PACKAGES_DIR, "desktop", "resources", "third-party")) continue
    if (statSync(full).isDirectory()) walk(full, out)
    else if (SOURCE_EXT.test(entry)) out.push(full)
  }
  return out
}

type Scan = {
  imported: Set<string>
  usesNode: boolean
  usesBun: boolean
  scripts: string
}

function scan(root: string): Scan {
  const imported = new Set<string>()
  let usesNode = false
  let usesBun = false

  for (const file of walk(root)) {
    const text = stripCommentLines(readFileSync(file, "utf8"))
    for (const pattern of SPECIFIER_PATTERNS) {
      pattern.lastIndex = 0
      for (const match of text.matchAll(pattern)) {
        const specifier = match[1]!
        if (specifier.startsWith("node:")) usesNode = true
        if (specifier.startsWith("bun:")) usesBun = true
        const name = packageNameOf(specifier)
        if (!name) continue
        if (NODE_BUILTINS.has(name)) {
          usesNode = true
          continue
        }
        if (name === "bun") {
          usesBun = true
          continue
        }
        imported.add(name)
      }
    }
  }

  for (const entry of readdirSync(root)) {
    if (!/^tsconfig.*\.json$/.test(entry)) continue
    const config = parseJSONC(readFileSync(join(root, entry), "utf8")) as {
      extends?: string | string[]
      compilerOptions?: { types?: string[] }
    }
    const extendsField: string[] = ([] as string[]).concat(config.extends ?? [])
    for (const value of extendsField) {
      const name = packageNameOf(value)
      if (name) imported.add(name)
    }
    for (const value of config.compilerOptions?.types ?? []) {
      if (value === "bun") usesBun = true
      else if (value === "node") usesNode = true
      else {
        const name = packageNameOf(value)
        if (name) imported.add(name)
      }
    }
  }

  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    scripts?: Record<string, string>
  }
  const scripts = Object.values(manifest.scripts ?? {}).join("\n")

  return { imported, usesNode, usesBun, scripts }
}

function typesTargetOf(name: string): string | undefined {
  if (!name.startsWith("@types/")) return undefined
  const tail = name.slice("@types/".length)
  return tail.includes("__") ? `@${tail.replace("__", "/")}` : tail
}

function typesPackageFor(name: string): string {
  return name.startsWith("@") ? `@types/${name.slice(1).replace("/", "__")}` : `@types/${name}`
}

function binNamesOf(dependency: string, from: string): string[] {
  for (const base of [from, REPO_ROOT]) {
    const manifest = join(base, "node_modules", dependency, "package.json")
    if (!existsSync(manifest)) continue
    const bin = (JSON.parse(readFileSync(manifest, "utf8")) as { bin?: string | Record<string, string> }).bin
    if (!bin) return []
    return typeof bin === "string" ? [dependency.split("/").pop()!] : Object.keys(bin)
  }
  return []
}

function invokedByScript(dependency: string, root: string, scripts: string): boolean {
  if (!scripts) return false
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return [dependency, ...binNamesOf(dependency, root)].some((name) =>
    new RegExp(`(?:^|[\\s"'/])${escape(name)}(?:$|[\\s"'])`, "m").test(scripts),
  )
}

describe("workspace dependency ledger", () => {
  const packages = workspacePackages()

  test("the ledger sees every workspace package", () => {
    expect(Object.keys(packages).sort()).toEqual([
      "app",
      "core",
      "desktop",
      "dht",
      "effect-drizzle-sqlite",
      "host",
      "http-recorder",
      "llm",
      "novaclaw",
      "plugin",
      "protocol",
      "schema",
      "script",
      "sdk",
      "server",
      "session-ui",
      "ui",
      "watchdog",
    ])
    for (const pkg of Object.keys(KEPT_WITHOUT_IMPORTS)) {
      expect(packages, `ledger names an unknown package ${pkg}`).toHaveProperty(pkg)
    }
    for (const pkg of Object.keys(KNOWN_UNDECLARED)) {
      expect(packages, `ledger names an unknown package ${pkg}`).toHaveProperty(pkg)
    }
  })

  for (const [pkg, root] of Object.entries(packages)) {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    const declared: Record<string, string> = {
      ...(manifest.dependencies ?? {}),
      ...(manifest.devDependencies ?? {}),
    }
    const result = scan(root)

    const isSatisfied = (name: string) => {
      if (result.imported.has(name)) return true
      if (name === "@types/bun") return result.usesBun
      if (name === "@types/node") return result.usesNode
      const target = typesTargetOf(name)
      if (target && result.imported.has(target)) return true
      return invokedByScript(name, root, result.scripts)
    }

    test(`${pkg}: every declared dependency is imported, or ledgered with a reason`, () => {
      const ledger = { ...KEPT_EVERYWHERE, ...(KEPT_WITHOUT_IMPORTS[pkg] ?? {}) }
      const unexplained = Object.keys(declared)
        .filter((name) => !isSatisfied(name))
        .filter((name) => !(name in ledger))
        .sort()
      expect(unexplained).toEqual([])
    })

    test(`${pkg}: the kept-without-imports ledger has no stale entries`, () => {
      const ledger = KEPT_WITHOUT_IMPORTS[pkg] ?? {}
      const stale = Object.keys(ledger)
        .filter((name) => !(name in declared) || isSatisfied(name))
        .sort()
      expect(stale).toEqual([])
      for (const [name, reason] of Object.entries(ledger)) {
        expect(reason.length, `${pkg} → ${name} needs a real reason`).toBeGreaterThan(20)
      }
    })

    test(`${pkg}: nothing is imported that the package does not declare`, () => {
      const own: string = manifest.name
      const undeclared = [...result.imported]
        .filter((name) => !(name in declared) && !(typesPackageFor(name) in declared))
        .filter((name) => name !== own)
        .sort()
      expect(undeclared).toEqual([...(KNOWN_UNDECLARED[pkg] ?? [])].sort())
    })
  }

  test("every shared kept-everywhere entry still explains at least one declaration", () => {
    for (const name of Object.keys(KEPT_EVERYWHERE)) {
      const stillNeeded = Object.values(packages).some((root) => {
        const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
        const declared = name in (manifest.dependencies ?? {}) || name in (manifest.devDependencies ?? {})
        if (!declared) return false
        const result = scan(root)
        return !result.imported.has(name) && !invokedByScript(name, root, result.scripts)
      })
      expect(stillNeeded, `${name} is in KEPT_EVERYWHERE but every declaring package now reaches it`).toBe(true)
    }
  })

  test("dependencies that ship via CSS are in `dependencies`, not `devDependencies`", () => {
    const shipped = [
      { pkg: "ui", name: "tailwindcss", via: "src/styles/tailwind/index.css (in `files` + `exports`)" },
      { pkg: "app", name: "tw-animate-css", via: "src/index.css (an `exports` entry)" },
    ]
    for (const { pkg, name, via } of shipped) {
      const manifest = JSON.parse(readFileSync(join(packages[pkg]!, "package.json"), "utf8"))
      expect(manifest.dependencies?.[name], `${pkg} → ${name} ships via ${via}`).toBeDefined()
      expect(manifest.devDependencies?.[name], `${pkg} → ${name} must not be a devDependency`).toBeUndefined()
    }
  })

  test("both drag-and-drop libraries in `app` still have importers", () => {
    const result = scan(packages.app!)
    expect(result.imported.has("@dnd-kit/solid")).toBe(true)
    expect(result.imported.has("@thisbeyond/solid-dnd")).toBe(true)
  })

  test("the scanner ignores prose, method calls named require, and virtual modules", () => {
    const fixture = [
      `// Baileys dynamic-imports them: without externalizing, \`import("audio-decode")\` fails`,
      ` * a comment line inside a block: require("phantom-block")`,
      `const error = yield* Effect.flip(client.require("missing-package"))`,
      `import("novaclaw-web-ui.gen.ts").then((m) => m.default)`,
      `import { real } from "real-package"`,
      `const lazy = await import("lazy-package")`,
      `const cjs = require("cjs-package")`,
    ].join("\n")
    const seen = new Set<string>()
    for (const pattern of SPECIFIER_PATTERNS) {
      pattern.lastIndex = 0
      for (const match of stripCommentLines(fixture).matchAll(pattern)) {
        const name = packageNameOf(match[1]!)
        if (name) seen.add(name)
      }
    }
    expect([...seen].sort()).toEqual(["cjs-package", "lazy-package", "real-package"])
  })
})
