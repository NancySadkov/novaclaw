import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


const ROOT = path.join(import.meta.dir, "..", "..", "..")
const PACKAGES = path.join(ROOT, "packages")
const SKIP_DIRS = new Set(["node_modules", "dist", "out", "gen", ".turbo", "build"])

const KEY_CONSTRUCTORS = new Set([
  "Context.Service",
  "Context.Reference",
  "Context.Tag",
  "Context.GenericTag",
  "Effect.Service",
  "HttpApiMiddleware.Service",
  "ConfigService.Service",
  "LayerMap.Service",
])

const DYNAMIC_ID_FORWARDERS = ["packages/novaclaw/src/effect/config-service.ts"]

const KNOWN_COLLISIONS: readonly string[] = []

type Registration = { readonly id: string; readonly file: string; readonly line: number; readonly ctor: string }

const sourceFiles = (() => {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name))
        continue
      }
      if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) found.push(path.join(dir, entry.name))
    }
  }
  walk(PACKAGES)
  return found
})()

const relative = (file: string) => path.relative(ROOT, file).replaceAll("\\", "/")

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

function skipSpace(text: string, index: number): number {
  let i = index
  while (i < text.length && /\s/.test(text.charAt(i))) i++
  return i
}

function skipTypeArguments(text: string, index: number): number {
  if (text.charAt(index) !== "<") return -1
  let depth = 0
  for (let i = index; i < text.length; i++) {
    const char = text.charAt(i)
    if (char === "<") depth++
    else if (char === ">") {
      if (text.charAt(i - 1) === "=") continue
      depth--
      if (depth === 0) return i + 1
    }
  }
  return -1
}

const CONSTRUCTOR_PATTERN = new RegExp(
  `\\b(${[...KEY_CONSTRUCTORS].map((name) => name.replace(".", "\\.")).join("|")})\\b`,
  "g",
)

const registrations: Registration[] = []
const dynamicSites: string[] = []

for (const file of sourceFiles) {
  const raw = fs.readFileSync(file, "utf8")
  const text = blankComments(raw)
  CONSTRUCTOR_PATTERN.lastIndex = 0
  let match = CONSTRUCTOR_PATTERN.exec(text)
  for (; match !== null; match = CONSTRUCTOR_PATTERN.exec(text)) {
    let i = skipSpace(text, match.index + match[0].length)
    if (text.charAt(i) === "<") {
      const afterTypeArguments = skipTypeArguments(text, i)
      if (afterTypeArguments === -1) continue
      i = skipSpace(text, afterTypeArguments)
    }
    if (text.charAt(i) !== "(") continue
    i = skipSpace(text, i + 1)
    if (text.charAt(i) === ")") {
      i = skipSpace(text, i + 1)
      if (text.charAt(i) !== "(") continue
      i = skipSpace(text, i + 1)
    }
    const quote = text.charAt(i)
    const close = quote === '"' || quote === "'" || quote === "`" ? text.indexOf(quote, i + 1) : -1
    if (close === -1) {
      dynamicSites.push(relative(file))
      continue
    }
    registrations.push({
      id: raw.slice(i + 1, close),
      file: relative(file),
      line: text.slice(0, match.index).split("\n").length,
      ctor: match[0],
    })
  }
}

const byId = new Map<string, Registration[]>()
for (const registration of registrations) {
  const existing = byId.get(registration.id)
  if (existing) existing.push(registration)
  else byId.set(registration.id, [registration])
}

const collisions = [...byId.entries()].filter(([, sites]) => sites.length > 1)

describe("Context key uniqueness", () => {
  test("the scan actually found the tree", () => {
    expect(sourceFiles.length).toBeGreaterThan(1000)
    expect(registrations.length).toBeGreaterThan(150)
    const constructorsSeen = new Set(registrations.map((entry) => entry.ctor))
    expect(constructorsSeen.has("Context.Service")).toBe(true)
    expect(constructorsSeen.has("Context.Reference")).toBe(true)
    expect(constructorsSeen.has("HttpApiMiddleware.Service")).toBe(true)
    expect([...constructorsSeen].filter((name) => !KEY_CONSTRUCTORS.has(name))).toEqual([])
  })

  test("knows every service-key constructor in the tree", () => {
    const declared = new Set<string>()
    for (const file of sourceFiles) {
      const text = blankComments(fs.readFileSync(file, "utf8"))
      for (const declaration of text.matchAll(
        /\bextends\s+([A-Za-z_$][\w$]*\.(?:Service|Tag|GenericTag|Reference))\b/g,
      ))
        declared.add(declaration[1])
    }
    expect(declared.size).toBeGreaterThan(0)
    expect([...declared].filter((name) => !KEY_CONSTRUCTORS.has(name)).sort()).toEqual([])
  })

  test("every service key is a literal the scan can read", () => {
    expect([...new Set(dynamicSites)].sort()).toEqual([...DYNAMIC_ID_FORWARDERS].sort())
  })

  test("no two implementations share a Context key", () => {
    const unexpected = collisions
      .filter(([id]) => !KNOWN_COLLISIONS.includes(id))
      .map(([id, sites]) => `${id} <- ${sites.map((site) => `${site.file}:${site.line} (${site.ctor})`).join(", ")}`)
      .sort()
    expect(unexpected).toEqual([])
  })

  test("the known-collision ledger can only shrink", () => {
    const stillColliding = KNOWN_COLLISIONS.filter((id) => (byId.get(id)?.length ?? 0) > 1)
    expect(stillColliding).toEqual([...KNOWN_COLLISIONS])
  })

  test("the two schema-error middlewares hold distinct keys", () => {
    const protocolSites = byId.get("@novaclaw/HttpApiSchemaError") ?? []
    const instanceSites = byId.get("@novaclaw/ExperimentalHttpApiSchemaError") ?? []
    expect(protocolSites.map((entry) => entry.file)).toEqual(["packages/protocol/src/middleware/schema-error.ts"])
    expect(instanceSites.map((entry) => entry.file)).toEqual([
      "packages/novaclaw/src/server/routes/instance/httpapi/middleware/schema-error.ts",
    ])
  })

  test("the two server-auth configs hold distinct keys", () => {
    const serverSites = byId.get("@novaclaw/ServerAuthConfig") ?? []
    const instanceSites = byId.get("@novaclaw/InstanceServerAuthConfig") ?? []
    expect(serverSites.map((entry) => entry.file)).toEqual(["packages/server/src/auth.ts"])
    expect(instanceSites.map((entry) => entry.file)).toEqual(["packages/novaclaw/src/server/auth.ts"])
  })
})
