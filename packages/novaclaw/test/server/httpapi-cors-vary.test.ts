import { afterEach, describe, expect, test } from "bun:test"
import { Server } from "../../src/server/server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances } from "../fixture/fixture"

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

function app() {
  return Server.Default().app
}

const PREFLIGHT_HEADERS = {
  origin: "http://localhost:3000",
  "access-control-request-method": "POST",
  "access-control-request-headers": "content-type, x-novaclaw-directory",
}

describe("CORS preflight Vary header", () => {
  test("HTTP API backend preflight Vary contains Origin", async () => {
    const response = await app().request("/global/config", {
      method: "OPTIONS",
      headers: PREFLIGHT_HEADERS,
    })

    expect([200, 204]).toContain(response.status)
    expect(response.headers.get("access-control-allow-origin")).toBe("http://localhost:3000")
    expect((response.headers.get("vary") ?? "").toLowerCase()).toContain("origin")
  })

  test("HTTP API backend preflight Vary still preserves Access-Control-Request-Headers", async () => {
    const response = await app().request("/global/config", {
      method: "OPTIONS",
      headers: PREFLIGHT_HEADERS,
    })

    const vary = (response.headers.get("vary") ?? "").toLowerCase()
    expect(vary).toContain("origin")
    expect(vary).toContain("access-control-request-headers")
  })

  test("HTTP API backend does not duplicate Origin in Vary", async () => {
    const response = await app().request("/global/config", {
      method: "OPTIONS",
      headers: PREFLIGHT_HEADERS,
    })

    const vary = response.headers.get("vary") ?? ""
    const originCount = vary
      .split(",")
      .map((s: string) => s.trim().toLowerCase())
      .filter((s: string) => s === "origin").length
    expect(originCount).toBe(1)
  })
})

describe("a refused CORS preflight is not a cacheable answer", () => {
  const REFUSED = { ...PREFLIGHT_HEADERS, origin: "https://evil.example" }

  test("the refusal carries no allow-origin", async () => {
    const response = await app().request("/global/config", { method: "OPTIONS", headers: REFUSED })
    expect(response.headers.get("access-control-allow-origin")).toBeNull()
  })

  test("the refusal may not be kept: freshness is zero and no store is permitted", async () => {
    const response = await app().request("/global/config", { method: "OPTIONS", headers: REFUSED })
    expect(response.headers.get("access-control-max-age")).toBe("0")
    expect(response.headers.get("cache-control")).toContain("no-store")
  })

  test("the refusal says it varies by origin, or a cache may spend it on another", async () => {
    const response = await app().request("/global/config", { method: "OPTIONS", headers: REFUSED })
    expect((response.headers.get("vary") ?? "").toLowerCase()).toContain("origin")
  })
})
