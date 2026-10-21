import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

const HTTPAPI = path.resolve(import.meta.dir, "../../src/server/routes/instance/httpapi")
const api = fs.readFileSync(path.join(HTTPAPI, "api.ts"), "utf8")
const server = fs.readFileSync(path.join(HTTPAPI, "server.ts"), "utf8")

const composed = (() => {
  const start = api.indexOf("export const NovaClawHttpApi")
  const end = api.indexOf(".annotate(", start)
  expect(start, "api.ts no longer declares NovaClawHttpApi").toBeGreaterThan(-1)
  return [...api.slice(start, end).matchAll(/\.addHttpApi\((\w+)\)/g)].map((m) => m[1]!)
})()

const mountedAs = (name: string): string => {
  const alias = api.match(new RegExp(`export const ${name}\\b[^=]*= (\\w+\\(\\))`))
  return alias?.[1] ?? name
}

const builders = new Map<string, string>()
for (const m of server.matchAll(/const (\w+) = HttpApiBuilder\.layer\(([\w().]+)\)/g)) builders.set(m[2]!, m[1]!)

const merged = (() => {
  const fn = server.indexOf("export function createRoutes(")
  const start = server.indexOf("Layer.mergeAll(", fn)
  const end = server.indexOf(").pipe(", start)
  expect(start, "server.ts createRoutes no longer merges its routes with Layer.mergeAll").toBeGreaterThan(fn)
  const direct = new Set(server.slice(start, end).match(/\b\w+\b/g) ?? [])
  for (const m of server.matchAll(/const (\w+) = (\w+)\.pipe\(/g)) if (direct.has(m[1]!)) direct.add(m[2]!)
  return direct
})()

describe("serve parity: the published API is the mounted API", () => {
  test("the composition is what this test expects to be reading", () => {
    expect(composed.length).toBeGreaterThanOrEqual(3)
    expect(builders.size).toBeGreaterThanOrEqual(3)
  })

  test("🔴 every member of NovaClawHttpApi has exactly one HttpApiBuilder in server.ts", () => {
    const unmounted = composed.filter((name) => !builders.has(mountedAs(name)))
    expect(unmounted, "published in /doc and served by nobody").toEqual([])
    for (const name of composed) {
      const expr = mountedAs(name)
      const count = [...server.matchAll(new RegExp(`HttpApiBuilder\\.layer\\(${expr.replace(/[().]/g, "\\$&")}\\)`, "g"))].length
      expect(count, `${name} is mounted ${count} times`).toBe(1)
    }
  })

  test("every builder for a composed API reaches createRoutes' Layer.mergeAll", () => {
    const orphaned = composed
      .map((name) => [name, builders.get(mountedAs(name))!] as const)
      .filter(([, routes]) => !merged.has(routes))
      .map(([name, routes]) => `${name} (built as ${routes}, never merged)`)
    expect(orphaned).toEqual([])
  })

  test("the scan bites (negative control)", () => {
    expect(builders.has("NoSuchApi")).toBe(false)
    expect(mountedAs("ServerApi")).toBe("runtimeApi()")
  })
})
