import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { ConfigProvider, Effect, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { CommunitySeeds } from "@novaclaw/core/community/seeds"
import { Offline } from "@novaclaw/core/offline"
import { MDNS } from "../../src/server/mdns"
import { CommunityPaths } from "../../src/server/routes/instance/httpapi/groups/community"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"


function app() {
  const handler = HttpRouter.toWebHandler(
    HttpApiApp.routes.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({})))),
    { disableLogger: true },
  ).handler
  return (path: string, directory: string) =>
    handler(
      new Request(new URL(path, "http://localhost"), {
        method: "POST",
        headers: { "x-novaclaw-directory": directory, "content-type": "application/json", "content-length": "2" },
        body: "{}",
      }),
      HttpApiApp.context,
    )
}

afterEach(async () => {
  CommunityConsent.resetGate()
  Offline.resetPolicy()
  delete process.env["NOVACLAW_OFFLINE"]
  await disposeAllInstances()
  await resetDatabase()
})

describe("discovery asks the gate before it opens a socket (Codex P2)", () => {
  const REFUSALS = [
    {
      name: "never consented",
      gate: () => CommunityConsent.applied({ consented: false, enabled: false }, { enabled: false }),
      expect: ["never_consented"],
    },
    {
      name: "switched off",
      gate: () => CommunityConsent.applied({ consented: true, enabled: false }, { enabled: false }),
      expect: ["switched_off"],
    },
  ]

  for (const refusal of REFUSALS) {
    test(`🔴 ${refusal.name}: no mDNS browse, no DNS resolve, and it says why`, async () => {
      await using tmp = await tmpdir({ git: true, config: { formatter: false } })
      const browse = spyOn(MDNS, "browse")
      const resolve = spyOn(CommunitySeeds, "resolve")
      try {
        refusal.gate()
        const response = await app()(CommunityPaths.discover, tmp.path)
        const body = (await response.json()) as { refused?: string[]; learned: number; seedsAsked: boolean }

        expect(browse, "the LAN must not be probed by an instance that has not joined").toHaveBeenCalledTimes(0)
        expect(resolve, "the seed zone must not be resolved either").toHaveBeenCalledTimes(0)
        expect(body.refused).toEqual(refusal.expect)
        expect(body.seedsAsked).toBe(false)
      } finally {
        browse.mockRestore()
        resolve.mockRestore()
      }
    })
  }

  test("🔴 airgapped: the same, and the airgap is named beside any other reason", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false } })
    process.env["NOVACLAW_OFFLINE"] = "true"
    const browse = spyOn(MDNS, "browse")
    const resolve = spyOn(CommunitySeeds, "resolve")
    try {
      CommunityConsent.applied({ consented: true, enabled: true }, { enabled: true })
      const response = await app()(CommunityPaths.discover, tmp.path)
      const body = (await response.json()) as { refused?: string[] }

      expect(browse, "an airgapped machine must not emit LAN multicast").toHaveBeenCalledTimes(0)
      expect(resolve, "an airgapped machine must not resolve a seed zone").toHaveBeenCalledTimes(0)
      expect(body.refused).toEqual(["airgap"])
    } finally {
      browse.mockRestore()
      resolve.mockRestore()
    }
  })

  test("⚠️ and the control: a joined instance really does browse and resolve", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false } })
    const browse = spyOn(MDNS, "browse").mockResolvedValue([])
    const resolve = spyOn(CommunitySeeds, "resolve").mockReturnValue(Effect.succeed([]))
    try {
      CommunityConsent.applied({ consented: true, enabled: true }, { enabled: false })
      const response = await app()(CommunityPaths.discover, tmp.path)
      const body = (await response.json()) as { refused?: string[] }

      expect(browse).toHaveBeenCalledTimes(1)
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(body.refused, "nothing refused it, so nothing is claimed to have").toBeUndefined()
    } finally {
      browse.mockRestore()
      resolve.mockRestore()
    }
  })
})
