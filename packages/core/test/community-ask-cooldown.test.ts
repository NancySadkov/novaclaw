import { describe, expect } from "bun:test"
import { generateKeyPairSync, sign as nodeSign } from "node:crypto"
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
import { CommunityTool } from "@novaclaw/core/tool/community"
import { Database } from "@novaclaw/core/database/database"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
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

const stranger = () => mintIdentity().networkID

const provingIdentity = (identity: MintedIdentity, url: URL): Response | undefined => {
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

const DEAD = "http://127.0.0.1:4"

describe("asking the same thing twice", () => {
  it.effect("⚠️ a peer we cannot reach is told THAT, not the cooldown", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: true })
      const sync = yield* CommunitySync.Service
      const nobody = stranger()

      for (let attempt = 0; attempt < 3; attempt++) {
        const result = yield* sync.askPeer(nobody, "what happened today?")
        expect(result.reason, "no route must never become a cooldown").toBe("no-route")
      }
    }),
  )

  it.effect("🔴 the cooldown does not start on an ask that reached NOBODY", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: true })
      const peers = yield* CommunityPeers.Service
      const sync = yield* CommunitySync.Service
      const peer = stranger()
      yield* peers.learn(peer, [DEAD], "lan")

      const first = yield* sync.askPeer(peer, "what happened today?")
      const second = yield* sync.askPeer(peer, "what happened today?")

      expect(first.reason).toBe("unreachable")
      expect(second.reason, "an unreachable peer must not look like a repeat").toBe("unreachable")
    }),
  )
})

describe("and the guard actually BITES", () => {
  it.effect("🔴 an identical question to a peer that ANSWERED THE PROBE is refused as too-soon", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: true })
      const peers = yield* CommunityPeers.Service
      const sync = yield* CommunitySync.Service
      const identity = mintIdentity()
      const peer = identity.networkID

      const server = Bun.serve({
        port: 0,
        fetch(request) {
          const proving = provingIdentity(identity, new URL(request.url))
          if (proving !== undefined) return proving
          return new Response("no", { status: 500 })
        },
      })

      try {
        yield* peers.learn(peer, [`http://127.0.0.1:${server.port}`], "lan")

        const first = yield* sync.askPeer(peer, "what happened today?")
        expect(first.reason, "the stub refuses the ask itself, which is fine").not.toBe("too-soon")

        const repeat = yield* sync.askPeer(peer, "what happened today?")
        expect(repeat.reason, "the same question inside the window must not be sent again").toBe("too-soon")

        const followUp = yield* sync.askPeer(peer, "and what about tomorrow?")
        expect(followUp.reason, "a follow-up is not a repeat").not.toBe("too-soon")
      } finally {
        server.stop(true)
      }
    }),
  )
})

describe("how long ONE ask can take", () => {
  it.effect("🔴 six stale routes cost what one costs", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: true })
      const peers = yield* CommunityPeers.Service
      const sync = yield* CommunitySync.Service
      const peer = stranger()

      const many = Array.from({ length: 6 }, (_, index) => `http://127.0.0.1:${4 + index}`)
      yield* peers.learn(peer, many, "lan")

      const started = Date.now()
      const result = yield* sync.askPeer(peer, "what happened today?")
      const took = Date.now() - started

      expect(result.reason).toBe("unreachable")
      expect(took, "six routes must not cost six budgets").toBeLessThan(CommunitySync.ASK_TOTAL_MS)
    }),
  )

  it.effect("⚠️ and the budgets stay in the order that makes them mean anything", () =>
    Effect.gen(function* () {
      expect(CommunitySync.ANSWER_TIMEOUT_MS).toBeGreaterThan(10_000)
      expect(CommunitySync.ASK_TOTAL_MS).toBeGreaterThanOrEqual(CommunitySync.ANSWER_TIMEOUT_MS)
      expect(CommunitySync.ASK_TOTAL_MS).toBeLessThan(6 * CommunitySync.ANSWER_TIMEOUT_MS)
    }),
  )
})

describe("what the agent is told", () => {
  it.effect("🔴 a cooldown refusal names it as OURS, not as the peer being silent", () =>
    Effect.gen(function* () {
      const message = CommunityTool.askFailure("nid_abc", "too-soon")
      expect(message).toContain("nid_abc")
      expect(message, "it must say the question was not sent").toContain("not sent again")
      expect(message, "and why that is a courtesy rather than a fault").toContain("costs them")
      const others = ["no-route", "unreachable", "bad-signature", "wrong-author", "no-answer"].map((reason) =>
        CommunityTool.askFailure("nid_abc", reason),
      )
      expect(others).not.toContain(message)
    }),
  )
})
