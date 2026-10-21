import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { CommunityDht } from "@novaclaw/core/community/dht"
import { httpRoutes, typedRoutes } from "@novaclaw/core/community/transport"


describe("the shapes an address arrives in", () => {
  test("🔴 a bare host:port survives — this is what the DHT returns", () => {
    expect(httpRoutes(["203.0.113.9:4096"]), "httpRoutes drops it, which is why learnFrom must not use it").toEqual([])
    expect(typedRoutes("203.0.113.9:4096")).toEqual(["https://203.0.113.9:4096", "http://203.0.113.9:4096"])
  })

  test("⚠️ HTTPS is tried FIRST, so a pasted public host is never silently downgraded", () => {
    const [first] = typedRoutes("nova.example.com:443")
    expect(first).toBe("https://nova.example.com")
  })

  test("an address that already carries a scheme is passed through UNCHANGED", () => {
    expect(typedRoutes("http://192.168.1.9:4096")).toEqual(["http://192.168.1.9:4096"])
    expect(typedRoutes("https://nova.example.com")).toEqual(["https://nova.example.com"])
  })

  test("⚠️ junk is still refused — this widened what is accepted, not what is dialled", () => {
    expect(typedRoutes("")).toEqual([])
    expect(typedRoutes("   ")).toEqual([])
    expect(typedRoutes("not a host at all")).toEqual([])
    expect(typedRoutes("http://[not a host]")).toEqual([])
  })

  test("⚠️ a PATH is allowed here, and refused one layer up — where it matters", () => {
    expect(typedRoutes("nova.example:4096/status")).toEqual([
      "https://nova.example:4096/status",
      "http://nova.example:4096/status",
    ])
    expect(CommunityDht.parse(JSON.stringify({ peers: ["evil.example:4096/../etc"] }))).toEqual([])
  })
})

describe("learnFrom uses the forgiving one", () => {
  const source = readFileSync(new URL("../src/community/sync.ts", import.meta.url), "utf8")
  const learnFrom = source.slice(source.indexOf('learnFrom: Effect.fn("CommunitySync.learnFrom")'))
  const body = learnFrom.slice(0, learnFrom.indexOf("discover: Effect.fn"))

  test("🔴 it normalises each address rather than filtering the list", () => {
    expect(body).toContain("typedRoutes(address)")
    expect(body, "httpRoutes(addresses) discards everything the DHT returns").not.toContain("httpRoutes(addresses)")
  })

  test("🔴 the route STORED is the one that answered, scheme and all", () => {
    expect(body).toContain("peers.learn(health.networkID, [route], source)")
    expect(body).not.toContain("peers.learn(health.networkID, [address], source)")
  })
})
