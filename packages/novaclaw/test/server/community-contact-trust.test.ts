import { afterEach, describe, expect, test } from "bun:test"
import { ConfigProvider, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"


function app() {
  return HttpRouter.toWebHandler(
    HttpApiApp.routes.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({})))),
    { disableLogger: true },
  ).handler
}

const handler = app()

const at = (route: string, directory: string, method: "GET" | "POST", body?: unknown) => {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return handler(
    new Request(`http://localhost${route}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-novaclaw-directory": directory,
        ...(payload === undefined ? {} : { "content-length": String(new TextEncoder().encode(payload).length) }),
      },
      ...(payload === undefined ? {} : { body: payload }),
    }),
    HttpApiApp.context,
  )
}

const send = (directory: string, method: "GET" | "POST", body?: unknown) => {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return handler(
    new Request("http://localhost/api/community/contact", {
      method,
      headers: {
        "content-type": "application/json",
        "x-novaclaw-directory": directory,
        ...(payload === undefined ? {} : { "content-length": String(new TextEncoder().encode(payload).length) }),
      },
      ...(payload === undefined ? {} : { body: payload }),
    }),
    HttpApiApp.context,
  )
}

const identity = (fill: number) => `nid_${Buffer.alloc(32, fill).toString("base64url")}`

describe("the other community fields that cross the same seam", () => {
  afterEach(() => CommunityConsent.resetGate())
  afterEach(disposeAllInstances)

  test("🔴 the ANSWERING state reaches the panel, with its budget", async () => {
    await using tmp = await tmpdir({
      git: true,
      config: { formatter: false, community: { consented: true, answers: { enabled: true, perDay: 7 } } },
    })

    const body = (await (await at("/api/community/participation", tmp.path, "GET")).json()) as {
      answers?: { enabled?: boolean; perDay?: number; today?: number }
    }
    expect(body.answers?.enabled).toBe(true)
    expect(body.answers?.perDay).toBe(7)
    expect(body.answers?.today).toBe(0)
  })

  test("🔴 DISCOVER reports how the seed door went, so an empty result can name its reason", async () => {
    await using tmp = await tmpdir({
      git: true,
      config: { formatter: false, community: { consented: true, seeds: { enabled: false } } },
    })

    const body = (await (await at("/api/community/discover", tmp.path, "POST", {})).json()) as {
      seedsAsked?: boolean
      seedsFound?: number
    }
    expect(body.seedsAsked).toBe(false)
    expect(body.seedsFound).toBe(0)
  })
})

describe("a trust rating survives the HTTP seam", () => {
  afterEach(() => CommunityConsent.resetGate())
  afterEach(disposeAllInstances)

  test("🔴 written, then read back with its VALUE — not merely a 200", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, community: { consented: true } } })
    const who = identity(0x41)

    const created = (await (await send(tmp.path, "POST", { networkID: who, petname: "my guru", trust: 4 })).json()) as {
      trust?: number
    }
    expect(created.trust).toBe(4)

    const listed = (await (await send(tmp.path, "GET")).json()) as ReadonlyArray<{
      networkID: string
      trust?: number
    }>
    expect(listed.find((entry) => entry.networkID === who)?.trust).toBe(4)
  })

  test("🔴 a rating can be CHANGED, and a rename does not clear it", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, community: { consented: true } } })
    const who = identity(0x42)

    await send(tmp.path, "POST", { networkID: who, petname: "my guru", trust: 5 })
    const lowered = (await (await send(tmp.path, "POST", { networkID: who, trust: 2 })).json()) as { trust?: number }
    expect(lowered.trust).toBe(2)

    const renamed = (await (await send(tmp.path, "POST", { networkID: who, petname: "renamed" })).json()) as {
      petname?: string
      trust?: number
    }
    expect(renamed.petname).toBe("renamed")
    expect(renamed.trust).toBe(2)
  })

  test("⚠️ out of range is CLAMPED, never refused", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, community: { consented: true } } })
    const who = identity(0x43)

    const high = (await (await send(tmp.path, "POST", { networkID: who, trust: 9 })).json()) as { trust?: number }
    expect(high.trust).toBe(5)
    const low = (await (await send(tmp.path, "POST", { networkID: who, trust: -3 })).json()) as { trust?: number }
    expect(low.trust).toBe(1)
  })

  test("⚠️ an unrated contact reports NO rating, not zero", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, community: { consented: true } } })
    const who = identity(0x44)

    const plain = (await (await send(tmp.path, "POST", { networkID: who })).json()) as { trust?: number }
    expect(plain.trust).toBeUndefined()
  })
})
