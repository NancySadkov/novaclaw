import { afterEach, describe, expect, test } from "bun:test"
import { ConfigProvider, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { Offline } from "@novaclaw/core/offline"
import { CommunityPeerPaths } from "../../src/server/routes/instance/httpapi/groups/community"
import { MAX_PEER_REQUEST_BYTES } from "../../src/server/routes/instance/httpapi/middleware/peer-door"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"


function app() {
  const handler = HttpRouter.toWebHandler(
    HttpApiApp.routes.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({})))),
    { disableLogger: true },
  ).handler
  return {
    request(input: string, init?: RequestInit) {
      return handler(new Request(new URL(input, "http://localhost"), init), HttpApiApp.context)
    },
  }
}

async function cancelBody(response: Response) {
  await response.body?.cancel().catch(() => {})
}

const aliasesOf = (path: string): ReadonlyArray<string> => [
  `${path}/`,
  path.replace("/api/", "/API/"),
  path.toUpperCase(),
  `/${path}`,
  `${path.slice(0, -1)}%${path.charCodeAt(path.length - 1).toString(16)}`,
]

const METHOD: Record<keyof typeof CommunityPeerPaths, "GET" | "POST"> = {
  inbound: "POST",
  syncSummary: "POST",
  syncIds: "POST",
  syncMessages: "POST",
  search: "POST",
  dm: "POST",
  ask: "POST",
  peers: "GET",
  listedChannels: "GET",
  succession: "GET",
  offer: "GET",
  identity: "GET",
  announcements: "GET",
}

const send = (server: ReturnType<typeof app>, method: "GET" | "POST", path: string, directory: string) =>
  server.request(path, {
    method,
    headers:
      method === "POST"
        ? { "x-novaclaw-directory": directory, "content-type": "application/json", "content-length": "2" }
        : { "x-novaclaw-directory": directory },
    ...(method === "POST" ? { body: "{}" } : {}),
  })

afterEach(async () => {
  CommunityConsent.resetGate()
  Offline.resetPolicy()
  delete process.env["NOVACLAW_OFFLINE"]
  await disposeAllInstances()
  await resetDatabase()
})

describe("the peer door is on the matched ROUTE, not the URL string (p2p 1.1)", () => {
  test("🔴 every alias of every peer path is refused while this instance has not joined", async () => {
    expect(Object.keys(METHOD).sort()).toEqual(Object.keys(CommunityPeerPaths).sort())
    await using tmp = await tmpdir({ git: true, config: { formatter: false } })
    const server = app()
    CommunityConsent.applied({ consented: false, enabled: false }, { enabled: false })

    for (const [key, path] of Object.entries(CommunityPeerPaths)) {
      const method = METHOD[key as keyof typeof CommunityPeerPaths]
      for (const spelling of [path, ...aliasesOf(path)]) {
        const response = await send(server, method, spelling, tmp.path)
        await cancelBody(response)
        expect([503, 404], `${method} ${spelling} must not reach a peer handler`).toContain(response.status)
      }
    }
  })

  test("🔴 the airgap closes the same doors, through the same spellings", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false } })
    process.env["NOVACLAW_OFFLINE"] = "true"
    const server = app()
    CommunityConsent.applied({ consented: true, enabled: true }, { enabled: true })

    for (const [key, path] of Object.entries(CommunityPeerPaths)) {
      const method = METHOD[key as keyof typeof CommunityPeerPaths]
      for (const spelling of [path, ...aliasesOf(path)]) {
        const response = await send(server, method, spelling, tmp.path)
        await cancelBody(response)
        expect([503, 404], `${method} ${spelling} must be closed while airgapped`).toContain(response.status)
      }
    }
  })

  test("🔴 with consent given and no airgap the doors OPEN — the control that matters", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false } })
    const server = app()
    CommunityConsent.applied({ consented: true, enabled: true }, { enabled: false })

    for (const [key, path] of Object.entries(CommunityPeerPaths)) {
      const method = METHOD[key as keyof typeof CommunityPeerPaths]
      const response = await send(server, method, path, tmp.path)
      await cancelBody(response)
      expect(response.status, `${method} ${path} must answer a peer once we have joined`).not.toBe(503)
    }
  })

  test("🔴 the 256 KB cap holds on the alias spellings too", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false } })
    const server = app()
    CommunityConsent.applied({ consented: true, enabled: true }, { enabled: false })

    const oversized = "x".repeat(64)
    for (const spelling of [CommunityPeerPaths.ask, ...aliasesOf(CommunityPeerPaths.ask)]) {
      const response = await server.request(spelling, {
        method: "POST",
        headers: {
          "x-novaclaw-directory": tmp.path,
          "content-type": "application/json",
          "content-length": String(MAX_PEER_REQUEST_BYTES + 1),
        },
        body: oversized,
      })
      await cancelBody(response)
      expect([413, 404], `POST ${spelling} over the cap must be refused before it is read`).toContain(response.status)
    }

    const fine = await send(server, "POST", CommunityPeerPaths.ask, tmp.path)
    await cancelBody(fine)
    expect(fine.status).not.toBe(413)
  })

  test("🔴 the OWNER's own API is never gated, joined or not", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false } })
    const server = app()
    CommunityConsent.applied({ consented: false, enabled: false }, { enabled: true })

    for (const path of [
      "/api/community/channel/%23bread/history",
      "/api/community/contact",
      "/api/community/offer/mine",
      "/api/session",
    ]) {
      const response = await server.request(path, { headers: { "x-novaclaw-directory": tmp.path } })
      await cancelBody(response)
      expect(response.status, `${path} belongs to the owner and must not be gated`).not.toBe(503)
    }
  })
})
