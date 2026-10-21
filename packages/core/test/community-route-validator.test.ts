import { describe, expect, test } from "bun:test"
import { CommunityRoute } from "@novaclaw/core/community/route"
import { CommunityTransport } from "@novaclaw/core/community/transport"


const API = "/api/community/identity"

describe("CommunityRoute.dialable — what may be dialled", () => {
  test("🔴 the injected shapes, and the property that makes them injections", () => {
    for (const injected of [
      "https://evil.example/#",
      "https://evil.example/?x=",
      "https://evil.example/admin?",
      "https://evil.example#fragment",
      "https://real.example@evil.example",
      "https://evil.example/a/../..",
      "https://evil.example/%2e%2e/admin",
      "https://evil.example/a%2Fb",
      "ftp://evil.example",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "not a url at all",
      "",
    ]) {
      expect(CommunityRoute.dialable(injected), `${injected} must not be dialable`).toBeUndefined()
    }
  })

  test("🔴 whatever survives, composing it with an API path yields THAT path", () => {
    for (const candidate of [
      "https://peer.example",
      "https://peer.example/",
      "https://peer.example:4096",
      "http://192.168.1.5:4096",
      "https://peer.example/nova",
      "https://peer.example/nova/",
      "HTTPS://Peer.Example:4096",
      "https://evil.example/#",
      "https://evil.example/?x=",
      "https://real.example@evil.example",
    ]) {
      const route = CommunityRoute.dialable(candidate)
      if (route === undefined) continue
      const composed = new URL(`${route}${API}`)
      expect(composed.pathname.endsWith(API), `${candidate} composed to ${composed.href}`).toBe(true)
      expect(composed.search, `${candidate} must not smuggle a query`).toBe("")
      expect(composed.hash, `${candidate} must not smuggle a fragment`).toBe("")
      expect(composed.username, `${candidate} must not smuggle userinfo`).toBe("")
    }
  })

  test("🔴 the control: an honest route survives, and a subpath mount survives WHOLE", () => {
    expect(CommunityRoute.dialable("https://peer.example")).toBe("https://peer.example")
    expect(CommunityRoute.dialable("https://peer.example:4096/")).toBe("https://peer.example:4096")
    expect(CommunityRoute.dialable("http://192.168.1.5:4096")).toBe("http://192.168.1.5:4096")
    expect(CommunityRoute.dialable("https://peer.example/nova/")).toBe("https://peer.example/nova")
    expect(CommunityRoute.dialable("HTTPS://Peer.Example/")).toBe(CommunityRoute.dialable("https://peer.example"))
  })

  test("🔴 HEARSAY may not name an address that only means something to US", () => {
    for (const local of [
      "http://127.0.0.1:4096",
      "http://localhost:4096",
      "http://sub.localhost:4096",
      "http://0.0.0.0:4096",
      "http://169.254.169.254",
      "http://[::1]:4096",
      "http://[fe80::1]:4096",
      "http://[::ffff:127.0.0.1]",
      "http://2130706433",
      "http://0x7f000001",
      "http://255.255.255.255",
    ]) {
      expect(
        CommunityRoute.dialable(local, { hearsay: true }),
        `${local} is not reachable from elsewhere`,
      ).toBeUndefined()
      expect(CommunityRoute.dialable(local), `${local} must still be dialable when we found it ourselves`).toBeDefined()
    }
    expect(CommunityRoute.dialable("https://peer.example", { hearsay: true })).toBe("https://peer.example")
    expect(CommunityRoute.dialable("http://192.168.1.5:4096", { hearsay: true })).toBe("http://192.168.1.5:4096")
    expect(CommunityRoute.dialable("http://10.0.0.9:4096", { hearsay: true })).toBe("http://10.0.0.9:4096")
  })

  test("🔴 a TYPED address goes through the same door", () => {
    expect(CommunityTransport.typedRoutes("example.com/a?x=")).toEqual([])
    expect(CommunityTransport.typedRoutes("192.168.1.5:4096")).toEqual([
      "https://192.168.1.5:4096",
      "http://192.168.1.5:4096",
    ])
    expect(CommunityTransport.typedRoutes("https://peer.example/")).toEqual(["https://peer.example"])
  })

  test("dialableAll de-duplicates by the CANONICAL form", () => {
    expect(
      CommunityRoute.dialableAll(["https://peer.example", "https://peer.example/", "HTTPS://PEER.EXAMPLE", "nope"]),
    ).toEqual(["https://peer.example"])
  })
})
