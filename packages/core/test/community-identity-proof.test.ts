import { sign as nodeSign } from "node:crypto"
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { CommunityChannels } from "@novaclaw/core/community/channels"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { CommunityDirect } from "@novaclaw/core/community/dm"
import { CommunityObservation } from "@novaclaw/core/community/observation"
import { CommunityOffer } from "@novaclaw/core/community/offer"
import { CommunityPeers } from "@novaclaw/core/community/peers"
import { CommunitySuccession } from "@novaclaw/core/community/succession"
import { CommunitySync } from "@novaclaw/core/community/sync"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { testEffect } from "./lib/effect"
import { mintIdentity, type MintedIdentity } from "./lib/community"


const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Database.node,
      InstanceIdentityStore.node,
      CommunityChannels.node,
      CommunityContacts.node,
      CommunityPeers.node,
      CommunityDirect.node,
      CommunityOffer.node,
      CommunitySuccession.node,
      CommunityObservation.node,
      CommunitySync.node,
    ]),
  ),
)

const honestIdentity = (identity: MintedIdentity, url: URL): Response | undefined => {
  if (url.pathname !== "/api/community/identity") return undefined
  const challenge = url.searchParams.get("challenge")
  const bytes = challenge === null ? undefined : InstanceIdentityStore.identityProofBytes(challenge)
  return Response.json({
    networkID: identity.networkID,
    ...(bytes === undefined
      ? {}
      : { proof: nodeSign(null, Buffer.from(bytes), identity.privateKey).toString("base64url") }),
  })
}

describe("who answers an address must PROVE it (Codex P1)", () => {
  test("the proof is bound to THIS challenge and to THAT key", () => {
    const peer = mintIdentity()
    const other = mintIdentity()
    const challenge = Buffer.alloc(32, 7).toString("base64url")
    const proof = nodeSign(
      null,
      Buffer.from(InstanceIdentityStore.identityProofBytes(challenge)!),
      peer.privateKey,
    ).toString("base64url")

    expect(InstanceIdentityStore.verifyIdentityProof(peer.networkID, challenge, proof)).toBe(true)
    expect(InstanceIdentityStore.verifyIdentityProof(other.networkID, challenge, proof)).toBe(false)
    expect(
      InstanceIdentityStore.verifyIdentityProof(peer.networkID, Buffer.alloc(32, 8).toString("base64url"), proof),
    ).toBe(false)
    for (const bad of [undefined, "", "!!!!", Buffer.alloc(64).toString("base64url")])
      expect(InstanceIdentityStore.verifyIdentityProof(peer.networkID, challenge, bad)).toBe(false)
    expect(InstanceIdentityStore.identityProofBytes(Buffer.alloc(8).toString("base64url"))).toBeUndefined()
  })

  it.effect("🔴 an endpoint claiming somebody else's identity is not believed", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: false })
      const peers = yield* CommunityPeers.Service
      const sync = yield* CommunitySync.Service
      const victim = mintIdentity()

      const impostor = Bun.serve({
        port: 0,
        fetch(request) {
          const url = new URL(request.url)
          if (url.pathname === "/api/community/identity") return Response.json({ networkID: victim.networkID })
          return Response.json({ received: true })
        },
      })

      try {
        const route = `http://127.0.0.1:${impostor.port}`
        expect(yield* sync.identify(route)).toBeUndefined()
        expect(yield* sync.learnFrom([route], "lan")).toBe(0)
        expect(yield* peers.list()).toEqual([])

        yield* peers.learn(victim.networkID, [route], "lan")
        const sent = yield* sync.sendDirect(victim.networkID, "private")
        expect(sent.sent).toBe(false)
        expect(yield* (yield* CommunityObservation.Service).about(victim.networkID)).toEqual([])
      } finally {
        impostor.stop(true)
      }
    }),
  )

  it.effect("🔴 the control: an endpoint that CAN prove it is believed, and nothing else changed", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: false })
      const sync = yield* CommunitySync.Service
      const peers = yield* CommunityPeers.Service
      const peer = mintIdentity()

      const honest = Bun.serve({
        port: 0,
        fetch(request) {
          const url = new URL(request.url)
          return honestIdentity(peer, url) ?? Response.json({ received: true })
        },
      })

      try {
        const route = `http://127.0.0.1:${honest.port}`
        expect((yield* sync.identify(route))?.networkID).toBe(peer.networkID)
        expect(yield* sync.learnFrom([route], "lan")).toBe(1)
        expect((yield* peers.list()).map((entry) => entry.networkID)).toEqual([peer.networkID])
      } finally {
        honest.stop(true)
      }
    }),
  )
})
