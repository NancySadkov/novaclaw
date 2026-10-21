import { afterEach, describe, expect, test } from "bun:test"
import { ConfigProvider, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { CommunityAdmission } from "@novaclaw/core/community/admission"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { readFileSync } from "node:fs"
import { CommunityReconcile } from "@novaclaw/core/community/reconcile"
import { CommunitySync } from "@novaclaw/core/community/sync"
import { Offline } from "@novaclaw/core/offline"
import { CommunityPeerPaths } from "../../src/server/routes/instance/httpapi/groups/community"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { cosignedRotation, mintIdentity } from "../../../core/test/lib/community"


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

const post = (server: ReturnType<typeof app>, path: string, directory: string, body: unknown) => {
  const payload = JSON.stringify(body)
  return server.request(path, {
    method: "POST",
    headers: {
      "x-novaclaw-directory": directory,
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(payload)),
    },
    body: payload,
  })
}

afterEach(async () => {
  CommunityAdmission.reset()
  CommunityConsent.resetGate()
  Offline.resetPolicy()
  await disposeAllInstances()
  await resetDatabase()
})

describe("the anonymous peer doors are bounded (Codex P1)", () => {
  test("🔴 a stranger in a loop is refused rather than served forever", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false } })
    const server = app()
    CommunityConsent.applied({ consented: true, enabled: true }, { enabled: false })

    let refused = 0
    let served = 0
    for (let i = 0; i < CommunityAdmission.PER_SOURCE_PER_MINUTE + 20; i++) {
      const response = await server.request(CommunityPeerPaths.identity, {
        headers: { "x-novaclaw-directory": tmp.path },
      })
      await cancelBody(response)
      if (response.status === 429) refused++
      else served++
    }
    expect(refused, "the loop must hit a ceiling").toBeGreaterThan(0)
    expect(served, "…and honest traffic below it must be served").toBeGreaterThan(0)
    expect(served).toBeLessThanOrEqual(CommunityAdmission.PER_SOURCE_PER_MINUTE)
  })

  test("🔴 a refusal tells the caller when to come back", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false } })
    const server = app()
    CommunityConsent.applied({ consented: true, enabled: true }, { enabled: false })
    for (let i = 0; i < CommunityAdmission.PER_SOURCE_PER_MINUTE; i++)
      await cancelBody(
        await server.request(CommunityPeerPaths.identity, { headers: { "x-novaclaw-directory": tmp.path } }),
      )

    const refused = await server.request(CommunityPeerPaths.identity, {
      headers: { "x-novaclaw-directory": tmp.path },
    })
    await cancelBody(refused)
    expect(refused.status).toBe(429)
    expect(refused.headers.get("retry-after")).toBe("60")
  })

  test("🔴 `GET /succession` serves at most what an honest caller reads — with a FULL table", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false } })
    const server = app()
    CommunityConsent.applied({ consented: true, enabled: true }, { enabled: false })

    const overflow = CommunitySync.MAX_SUCCESSIONS_PER_ANSWER + 12
    for (let i = 0; i < overflow; i++) {
      const statement = cosignedRotation(mintIdentity(), mintIdentity())
      const stored = await post(server, CommunityPeerPaths.succession, tmp.path, statement)
      await cancelBody(stored)
      expect(stored.status, "a co-signed statement is accepted by the anonymous door").toBe(200)
    }

    const response = await server.request(CommunityPeerPaths.succession, {
      headers: { "x-novaclaw-directory": tmp.path },
    })
    const body = (await response.json()) as { statements: readonly unknown[] }
    expect(body.statements.length).toBe(CommunitySync.MAX_SUCCESSIONS_PER_ANSWER)
  })

  test("🔴 `/sync/ids` answers a bounded number of ids, whatever is asked for", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false } })
    const server = app()
    CommunityConsent.applied({ consented: true, enabled: true }, { enabled: false })

    const buckets = Array.from({ length: 5_000 }, (_, i) => i)
    const response = await post(server, CommunityPeerPaths.syncIds, tmp.path, { topic: "whatever", buckets })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { ids: readonly string[] }
    expect(body.ids.length).toBeLessThanOrEqual(CommunityReconcile.MAX_IDS_PER_ANSWER)

    const handlers = readFileSync(
      new URL("../../src/server/routes/instance/httpapi/handlers/community.ts", import.meta.url),
      "utf8",
    )
    expect(handlers, "the door must answer through the bounded helper, not by slicing twice").toContain(
      "CommunityReconcile.answerIds(",
    )
  })
})
