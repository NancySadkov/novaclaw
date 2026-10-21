import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { ProviderReach } from "@novaclaw/core/provider-reach"

const run = <A>(effect: Effect.Effect<A>) => Effect.runPromise(effect)

const answering =
  (status = 200) =>
  async () => ({ ok: status < 400, status })
const throwing = (error: unknown) => async () => {
  throw error
}

describe("provider reachability", () => {
  test("an answering endpoint is ok, with a round trip", async () => {
    let clock = 1000
    const reach = await run(
      ProviderReach.probe({
        url: "https://api.example.test/v1",
        fetcher: answering(),
        now: () => (clock += 40),
      }),
    )
    expect(reach.verdict).toBe("ok")
    expect(reach.ms).toBeGreaterThan(0)
  })

  test("a 401 or 404 is still REACHABLE", async () => {
    for (const status of [401, 403, 404, 500]) {
      const reach = await run(ProviderReach.probe({ url: "https://x.test", fetcher: answering(status) }))
      expect(reach.verdict).toBe("ok")
    }
  })

  test("a transport failure is unreachable, and says what happened", async () => {
    const reach = await run(
      ProviderReach.probe({ url: "https://x.test", fetcher: throwing(new Error("ECONNREFUSED")) }),
    )
    expect(reach.verdict).toBe("unreachable")
    expect(reach.detail).toContain("ECONNREFUSED")
  })

  test("an airgap block is BLOCKED, never unreachable", async () => {
    const blocked = await run(
      ProviderReach.probe({ url: "https://x.test", fetcher: throwing(new Error("EgressBlocked: host not allowed")) }),
    )
    expect(blocked.verdict).toBe("blocked")
    expect(blocked.detail).toContain("offline mode")
  })

  test("a timeout is unreachable and names the budget", async () => {
    const reach = await run(
      ProviderReach.probe({
        url: "https://slow.test",
        timeoutMs: 10,
        fetcher: (_url, signal) =>
          new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
      }),
    )
    expect(reach.verdict).toBe("unreachable")
    expect(reach.detail).toContain("10 ms")
  })
})

describe("blockedByPolicy — answer from the policy, do not spend a request to learn it", () => {
  const policy = (enabled: boolean, hosts: string[] = []) => ({ enabled, allowedHosts: new Set(hosts) })

  test("nothing is blocked with the airgap off", () => {
    expect(ProviderReach.blockedByPolicy(policy(false), "https://api.openai.test/v1")).toBe(false)
  })

  test("a WAN host is blocked with the airgap on", () => {
    expect(ProviderReach.blockedByPolicy(policy(true), "https://api.openai.test/v1")).toBe(true)
  })

  test("an allow-listed host is not blocked", () => {
    expect(ProviderReach.blockedByPolicy(policy(true, ["searx.lan"]), "https://searx.lan/search")).toBe(false)
  })

  test("loopback is never blocked, even sealed", () => {
    for (const url of ["http://localhost:8010/v1", "http://127.0.0.1:4096/health", "http://[::1]:3000/"])
      expect(ProviderReach.blockedByPolicy(policy(true), url)).toBe(false)
  })
})

describe("which provider the board speaks for", () => {
  const presets = { deepseek: { baseURL: "https://api.deepseek.com/v1" }, named: {} }

  test("names the provider behind the default model, with its address", () => {
    expect(ProviderReach.targetOf({ model: "deepseek/deepseek-chat", presets })).toEqual({
      name: "deepseek",
      baseURL: "https://api.deepseek.com/v1",
    })
  })

  test("splits on the FIRST slash, because a model id may contain more", () => {
    expect(ProviderReach.targetOf({ model: "nvidia/Qwen3.6-35B/A3B", presets })?.name).toBe("nvidia")
  })

  test("a provider with no configured address is named but not probeable", () => {
    expect(ProviderReach.targetOf({ model: "named/some-model", presets })).toEqual({ name: "named" })
  })

  test("a user-configured model is found by its own url, not just by presets", () => {
    expect(
      ProviderReach.targetOf({
        model: "spark-holo/holo3.1",
        models: { "holo3.1": { url: "http://spark-0693.local:8010/v1" } },
        presets,
      }),
    ).toEqual({ name: "spark-holo", baseURL: "http://spark-0693.local:8010/v1" })
  })

  test("the configured address WINS over a preset of the same name", () => {
    expect(
      ProviderReach.targetOf({
        model: "deepseek/deepseek-chat",
        models: { "deepseek-chat": { url: "http://my-proxy.local/v1" } },
        presets,
      })?.baseURL,
    ).toBe("http://my-proxy.local/v1")
  })

  test("no default model yields NO row rather than a row about nothing", () => {
    expect(ProviderReach.targetOf({ model: undefined, presets })).toBeUndefined()
    expect(ProviderReach.targetOf({ model: "   ", presets })).toBeUndefined()
    expect(ProviderReach.targetOf({ model: "/orphan", presets })).toBeUndefined()
  })

  test("an empty configured address is treated as absent, not as a URL", () => {
    expect(ProviderReach.targetOf({ model: "blank/m", presets: { blank: { baseURL: "" } } })).toEqual({
      name: "blank",
    })
  })
})
