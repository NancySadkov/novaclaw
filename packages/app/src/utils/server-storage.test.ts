import { describe, expect, test } from "bun:test"
import { createServerStorage } from "./server-storage"

type Call = { route: string; method: string; body?: unknown }

const fakeHome = (initial: Record<string, Record<string, string>> = {}, failWrites = 0) => {
  const data = new Map(Object.entries(initial).map(([scope, values]) => [scope, new Map(Object.entries(values))]))
  const calls: Call[] = []
  let failures = failWrites
  const fetcher = (async (_server: unknown, request: { route: string; method?: string; body?: unknown }) => {
    const method = request.method ?? "GET"
    calls.push({ route: request.route, method, ...(request.body === undefined ? {} : { body: request.body }) })
    const [, , scope, key] = request.route.split("/").map(decodeURIComponent)
    const values = data.get(scope!) ?? new Map<string, string>()
    data.set(scope!, values)
    if (method === "GET") return Object.fromEntries(values)
    if (failures > 0) {
      failures -= 1
      throw new Error("home server unreachable")
    }
    if (method === "PUT") values.set(key!, (request.body as { value: string }).value)
    if (method === "DELETE") values.delete(key!)
    return true
  }) as never
  const timers: (() => void)[] = []
  const storage = createServerStorage({
    home: () => ({ url: "http://home.test" }),
    fetcher,
    schedule: (run) => void timers.push(run),
  })
  const tick = async () => {
    while (timers.length > 0) timers.shift()!()
    await storage.flush()
  }
  return { storage, calls, data, tick }
}

describe("client state lives on the home server", () => {
  test("a scope is read once, from the home server", async () => {
    const home = fakeHome({ "novaclaw.global.dat": { language: '{"locale":"de"}' } })
    const scope = home.storage("novaclaw.global.dat")
    expect(await scope.getItem("language")).toBe('{"locale":"de"}')
    expect(await scope.getItem("missing")).toBeNull()
    expect(home.calls.filter((call) => call.method === "GET")).toHaveLength(1)
  })

  test("writes are coalesced per key and reach the server", async () => {
    const home = fakeHome()
    const scope = home.storage("novaclaw.global.dat")
    await scope.setItem("server", "a")
    await scope.setItem("server", "b")
    await scope.setItem("server", "c")
    expect(await scope.getItem("server")).toBe("c")
    await home.tick()
    expect(home.calls.filter((call) => call.method === "PUT")).toHaveLength(1)
    expect(home.data.get("novaclaw.global.dat")?.get("server")).toBe("c")
  })

  test("🔴 a write the home server refused is retried, never dropped", async () => {
    const home = fakeHome({}, 1)
    const scope = home.storage("default.dat")
    await scope.setItem("shortcuts", "[1]")
    await home.tick()
    expect(home.data.get("default.dat")?.get("shortcuts")).toBeUndefined()
    await home.tick()
    expect(home.data.get("default.dat")?.get("shortcuts")).toBe("[1]")
  })

  test("removal deletes on the server", async () => {
    const home = fakeHome({ "default.dat": { gone: "x" } })
    const scope = home.storage("default.dat")
    await scope.removeItem("gone")
    await home.tick()
    expect(home.data.get("default.dat")?.has("gone")).toBe(false)
  })

  test("🔴 a key carrying the scope separator (NUL) round-trips without a control character on the wire", async () => {
    const home = fakeHome()
    const scope = home.storage("novaclaw.global.dat")
    const key = `http://127.0.0.1:4102${String.fromCharCode(0)}notification`
    await scope.setItem(key, "{}")
    await home.tick()
    const stored = [...(home.data.get("novaclaw.global.dat")?.keys() ?? [])]
    expect(stored).toEqual(["http://127.0.0.1:4102%00notification"])
    const fresh = fakeHome({ "novaclaw.global.dat": { [stored[0]!]: "{}" } })
    expect(await fresh.storage("novaclaw.global.dat").getItem(key)).toBe("{}")
  })

  test("🔴 a write the home server REFUSES (4xx) is not retried forever", async () => {
    const calls: string[] = []
    const timers: (() => void)[] = []
    const { InstanceFetchError } = await import("./instance-fetch")
    const storage = createServerStorage({
      home: () => ({ url: "http://home.test" }),
      schedule: (run) => void timers.push(run),
      fetcher: (async (_server: unknown, request: { method?: string; route: string }) => {
        calls.push(request.method ?? "GET")
        if ((request.method ?? "GET") === "GET") return {}
        throw new InstanceFetchError({ method: "PUT", route: request.route, status: 400, message: "no", kind: undefined, text: "" })
      }) as never,
    })
    const original = console.error
    console.error = () => undefined
    try {
      await storage("default.dat").setItem("x", "1")
      for (let round = 0; round < 3; round++) {
        while (timers.length > 0) timers.shift()!()
        await storage.flush()
      }
    } finally {
      console.error = original
    }
    expect(calls.filter((method) => method === "PUT")).toHaveLength(1)
  })

  test("without a known home server, a read fails instead of inventing state", async () => {
    const storage = createServerStorage({ home: () => undefined })
    await expect(storage("default.dat").getItem("x")).rejects.toThrow()
  })
})
