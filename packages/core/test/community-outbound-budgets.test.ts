import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { CommunityChannels } from "@novaclaw/core/community/channels"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { CommunityMessage } from "@novaclaw/core/community/message"
import { CommunityDirect } from "@novaclaw/core/community/dm"
import { CommunityObservation } from "@novaclaw/core/community/observation"
import { CommunityOffer } from "@novaclaw/core/community/offer"
import { CommunityPeers } from "@novaclaw/core/community/peers"
import { CommunitySuccession } from "@novaclaw/core/community/succession"
import { CommunitySync } from "@novaclaw/core/community/sync"
import { CommunityTransport } from "@novaclaw/core/community/transport"
import { CommunityWork } from "@novaclaw/core/community/work"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { testEffect } from "./lib/effect"
import { mintIdentity } from "./lib/community"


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
      CommunityTransport.node,
      CommunitySync.node,
    ]),
  ),
)

const DEAD = "http://127.0.0.1:9"

describe("what one catch-up may spend (review §2)", () => {
  it.effect("🔴 a sync that reached NOBODY leaves the window open for the peer who arrives next", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: false })
      const channels = yield* CommunityChannels.Service
      const peers = yield* CommunityPeers.Service
      const sync = yield* CommunitySync.Service
      yield* channels.join("#NovaClaw")
      yield* peers.learn(mintIdentity().networkID, [DEAD], "lan")

      expect(yield* sync.sync("#NovaClaw")).toEqual({ peers: 0, fetched: 0 })

      let asked = 0
      const server = Bun.serve({
        port: 0,
        fetch(request) {
          if (new URL(request.url).pathname === "/api/community/sync/summary") {
            asked++
            return Response.json({ buckets: [] })
          }
          return new Response("no", { status: 404 })
        },
      })
      try {
        yield* peers.learn(mintIdentity().networkID, [`http://127.0.0.1:${server.port}`], "lan")
        yield* sync.sync("#NovaClaw")
        expect(asked, "a sync that reached nobody must not block the one that would").toBe(1)
      } finally {
        server.stop(true)
      }
    }),
  )

  it.effect("🔴 a route that just failed is skipped, so the next attempt starts further along", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: false })
      const channels = yield* CommunityChannels.Service
      const peers = yield* CommunityPeers.Service
      const sync = yield* CommunitySync.Service
      yield* channels.join("#NovaClaw")

      let asked = 0
      const server = Bun.serve({
        port: 0,
        fetch(request) {
          if (new URL(request.url).pathname === "/api/community/sync/summary") {
            asked++
            return new Response("no", { status: 500 })
          }
          return new Response("no", { status: 404 })
        },
      })
      try {
        yield* peers.learn(mintIdentity().networkID, [`http://127.0.0.1:${server.port}`], "lan")
        yield* sync.sync("#NovaClaw")
        expect(asked).toBe(1)
        yield* sync.sync("#NovaClaw")
        expect(asked, "a remembered failure is skipped, not re-dialled").toBe(1)
      } finally {
        server.stop(true)
      }
    }),
  )

  it.effect("⚠️ and the control: a room that WAS caught up still holds its cooldown", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: false })
      const channels = yield* CommunityChannels.Service
      const peers = yield* CommunityPeers.Service
      const sync = yield* CommunitySync.Service
      yield* channels.join("#NovaClaw")

      let asked = 0
      const server = Bun.serve({
        port: 0,
        fetch(request) {
          if (new URL(request.url).pathname === "/api/community/sync/summary") {
            asked++
            return Response.json({ buckets: [] })
          }
          return new Response("no", { status: 404 })
        },
      })
      try {
        yield* peers.learn(mintIdentity().networkID, [`http://127.0.0.1:${server.port}`], "lan")
        yield* sync.sync("#NovaClaw")
        expect(asked).toBe(1)
        yield* sync.sync("#NovaClaw")
        expect(asked, "a successful catch-up holds its window").toBe(1)
      } finally {
        server.stop(true)
      }
    }),
  )

  it.effect("🔴 one `say` does not open a socket to every route the peer table holds", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: false })
      const channels = yield* CommunityChannels.Service
      const peers = yield* CommunityPeers.Service
      const transport = yield* CommunityTransport.Service
      yield* channels.join("#NovaClaw")

      let hit = 0
      const servers = Array.from({ length: CommunityTransport.MAX_PUBLISH_TARGETS + 16 }, () =>
        Bun.serve({
          port: 0,
          fetch() {
            hit++
            return Response.json({ received: true })
          },
        }),
      )
      try {
        for (const server of servers)
          yield* peers.learn(mintIdentity().networkID, [`http://127.0.0.1:${server.port}`], "lan")

        const message = yield* CommunityMessage.sign({ channel: "#NovaClaw", body: "hello everyone" })
        yield* transport.publish(CommunityWork.prove(message)!)
        expect(hit, "the fan-out is bounded by what we chose, not by what strangers stored").toBeLessThanOrEqual(
          CommunityTransport.MAX_PUBLISH_TARGETS,
        )
        expect(hit).toBeGreaterThan(0)
      } finally {
        for (const server of servers) server.stop(true)
      }
    }),
  )

  it.effect("🔴 the numbers themselves are bounds a user can feel", () =>
    Effect.gen(function* () {
      expect(CommunitySync.SYNC_TOTAL_MS).toBeLessThanOrEqual(30_000)
      expect(CommunityTransport.PUBLISH_TOTAL_MS).toBeLessThanOrEqual(30_000)
      expect(CommunityTransport.MAX_PUBLISH_TARGETS).toBeLessThan(CommunityPeers.MAX_PEERS)
      expect(CommunitySync.MAX_SMALL_RESPONSE_BYTES).toBeLessThan(CommunityTransport.MAX_PEER_RESPONSE_BYTES)
    }),
  )
})
