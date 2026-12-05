import { describe, expect, test } from "bun:test"
import { Glob } from "bun"
import path from "node:path"
import { instanceLocated, InstanceFetchError } from "./instance-fetch"

const APP_SRC = path.resolve(import.meta.dir, "..")
const PROTOCOL_SRC = path.resolve(import.meta.dir, "../../../protocol/src")

const envelopedPaths = async () => {
  const found: string[] = []
  for await (const file of new Glob("**/*.ts").scan(PROTOCOL_SRC)) {
    const text = await Bun.file(path.join(PROTOCOL_SRC, file)).text()
    const endpoints = [...text.matchAll(/HttpApiEndpoint\.\w+\(\s*"[^"]+",\s*"([^"]+)"/g)]
    endpoints.forEach((endpoint, index) => {
      const body = text.slice(endpoint.index, endpoints[index + 1]?.index ?? text.length)
      if (/success:\s*Location\.response\(/.test(body)) found.push(endpoint[1]!)
    })
  }
  return found
}

const routePattern = (apiPath: string) =>
  new RegExp(
    "^" +
      apiPath
        .replace(/^\//, "")
        .split("/")
        .map((part) => (part.startsWith(":") ? "(?:\\$\\{[^}]*\\}|[^/]+)" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
        .join("/") +
      "(?:\\?.*)?$",
  )

const literalsIn = (expression: string) => [...expression.matchAll(/["'`]([^"'`]*)["'`]/g)].map((match) => match[1]!)

describe("a route that answers with its location and data is read through instanceLocated", () => {
  test("🔴 no hand-written instanceFetch reads an enveloped route as if it were bare", async () => {
    const enveloped = (await envelopedPaths()).map(routePattern)
    expect(enveloped.length, "the protocol still has enveloped routes to guard").toBeGreaterThan(0)
    const offenders: string[] = []
    for await (const file of new Glob("**/*.{ts,tsx}").scan(APP_SRC)) {
      if (file.includes(".test.")) continue
      const text = await Bun.file(path.join(APP_SRC, file)).text()
      if (!text.includes("instanceFetch")) continue
      const helpers = new Map<string, string>()
      for (const helper of text.matchAll(/const\s+(\w+)\s*=\s*\([^)]*\)\s*=>\s*(`[^`]*`|"[^"]*")/g))
        helpers.set(helper[1]!, helper[2]!)
      for (const call of text.matchAll(/instanceFetch(?:<[^(]*>)?\(\s*[\w.]+\s*,\s*\{[^}]*?route:\s*([^,}\n]+)/g)) {
        const expression = call[1]!.trim()
        const named = expression.match(/^(\w+)\(/)?.[1]
        const routes = literalsIn(named && helpers.has(named) ? helpers.get(named)! : expression)
        if (routes.some((route) => enveloped.some((pattern) => pattern.test(route)))) offenders.push(`${file}: ${expression}`)
      }
    }
    expect(offenders, "use instanceLocated for these routes").toEqual([])
  })

  const serving = (body: unknown) => ({
    url: "http://127.0.0.1:1",
    fetch: (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch,
  })

  test("it hands back the data and refuses an answer without its envelope", async () => {
    const enveloped = serving({ location: { directory: "/w", root: "/w", origin: "o" }, data: { erased: 2 } })
    expect(await instanceLocated<{ erased: number }>({ url: enveloped.url }, { route: "api/x", fetch: enveloped.fetch })).toEqual({
      erased: 2,
    })
    const bare = serving({ erased: 2 })
    expect(instanceLocated({ url: bare.url }, { route: "api/x", fetch: bare.fetch })).rejects.toBeInstanceOf(InstanceFetchError)
  })
})
