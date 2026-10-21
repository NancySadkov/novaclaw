import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { Effect } from "effect"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { CommunityObservation } from "@novaclaw/core/community/observation"
import { CommunityPeers } from "@novaclaw/core/community/peers"
import { CommunitySync } from "@novaclaw/core/community/sync"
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
      CommunityContacts.node,
      CommunityObservation.node,
      CommunityPeers.node,
    ]),
  ),
)

const identity = (fill: number) => `nid_${Buffer.alloc(32, fill).toString("base64url")}`

describe("CommunityPeers", () => {
  it.effect("a peer is a ROUTE, and routes accumulate rather than replace", () =>
    Effect.gen(function* () {
      const peers = yield* CommunityPeers.Service
      const peer = identity(1)
      expect(yield* peers.learn(peer, ["http://192.168.1.5:4096"], "lan")).toBe(true)
      yield* peers.learn(peer, ["https://example.org"], "px")

      const listed = yield* peers.list()
      expect(listed).toHaveLength(1)
      expect([...listed[0]!.routes].sort()).toEqual(["http://192.168.1.5:4096", "https://example.org"])
      expect(listed[0]!.source).toBe("lan")
    }),
  )

  it.effect("🔴 refuses our OWN identity, and anything that is not a public key", () =>
    Effect.gen(function* () {
      const peers = yield* CommunityPeers.Service
      const store = yield* InstanceIdentityStore.Service
      const me = (yield* store.identity()).networkID

      expect(yield* peers.learn(me, ["http://127.0.0.1:4096"])).toBe(false)
      expect(yield* peers.learn("not-a-key", ["http://example.org"])).toBe(false)
      expect(yield* peers.learn("nid_short", ["http://example.org"])).toBe(false)
      expect(yield* peers.list()).toEqual([])
    }).pipe(Effect.provide(InstanceIdentityStore.defaultLayer)),
  )

  it.effect("🔴 a BLOCKED peer is never handed to anyone who asks", () =>
    Effect.gen(function* () {
      const peers = yield* CommunityPeers.Service
      const contacts = yield* CommunityContacts.Service
      const loud = identity(2)
      const fine = identity(3)
      yield* peers.learn(loud, ["http://loud.example"])
      yield* peers.learn(fine, ["http://fine.example"])

      yield* contacts.add({ networkID: loud, petname: "loud" }).pipe(Effect.orDie)
      yield* contacts.setBlocked(loud, true)

      expect((yield* peers.sample()).map((peer) => peer.networkID)).toEqual([fine])
      expect((yield* peers.list()).map((peer) => peer.networkID).sort()).toEqual([loud, fine].sort())
    }),
  )

  it.effect("🔴 the table is BOUNDED — invented peers cost nothing to send", () =>
    Effect.gen(function* () {
      const peers = yield* CommunityPeers.Service
      const survivor = identity(200)
      yield* peers.learn(survivor, ["http://survivor.example"])
      yield* peers.seen(survivor)

      for (let index = 0; index < CommunityPeers.MAX_PEERS + 50; index++) {
        const key = Buffer.alloc(32)
        key.writeUInt32BE(index + 1, 0)
        yield* peers.learn(`nid_${key.toString("base64url")}`, [`http://invented-${index}.example`])
      }

      const listed = yield* peers.list()
      expect(listed.length).toBeLessThanOrEqual(CommunityPeers.MAX_PEERS)
      expect(listed.some((peer) => peer.networkID === survivor)).toBe(true)
    }),
  )

  it.effect("🔴 a ROTATED peer does not leave a second row for the same box", () =>
    Effect.gen(function* () {
      const peers = yield* CommunityPeers.Service
      const before = identity(11)
      const after = identity(12)
      const address = "http://192.168.1.50:4096"

      yield* peers.learn(before, [address], "lan")
      expect((yield* peers.list()).map((peer) => peer.networkID)).toEqual([before])

      yield* peers.learn(after, [address], "lan")
      const listed = yield* peers.list()
      expect(listed.map((peer) => peer.networkID)).toEqual([after])
      expect([...listed[0]!.routes]).toEqual([address])

      const elsewhere = identity(13)
      yield* peers.learn(elsewhere, ["http://10.0.0.9:4096"], "px")
      expect((yield* peers.list()).map((peer) => peer.networkID).sort()).toEqual([after, elsewhere].sort())
    }),
  )

  test("🔴 one sync operation reaches a BOUNDED number of peers", () => {
    const source = readFileSync(new URL("../src/community/sync.ts", import.meta.url), "utf8")
    const reachable = source.slice(source.indexOf("const reachable = Effect.gen"))
    const body = reachable.slice(0, reachable.indexOf("\n    })"))

    expect(body).toContain("CommunityReach.reachable(")
    expect(body).toContain("limit: MAX_PEERS_ASKED")
    const reach = readFileSync(new URL("../src/community/reach.ts", import.meta.url), "utf8")
    expect(reach.indexOf("out.slice(0, input.limit)")).toBeGreaterThan(reach.indexOf("already.add(route)"))
    expect(CommunitySync.MAX_PEERS_ASKED).toBeLessThanOrEqual(32)
  })

  it.effect("🔴 one px claim cannot put an unbounded address list on a peer", () =>
    Effect.gen(function* () {
      const peers = yield* CommunityPeers.Service
      const target = `nid_${Buffer.alloc(32, 9).toString("base64url")}`

      const flood = Array.from({ length: 5000 }, (_, i) => `http://10.0.0.1:${1000 + i}`)
      yield* peers.learn(target, flood, "px")
      const stored = (yield* peers.list()).find((entry) => entry.networkID === target)?.routes ?? []
      expect(stored.length).toBe(CommunityPeers.MAX_ROUTES_PER_PEER)

      yield* peers.learn(target, ["http://moved-here:9"], "px")
      const after = (yield* peers.list()).find((entry) => entry.networkID === target)?.routes ?? []
      expect(after.length).toBe(CommunityPeers.MAX_ROUTES_PER_PEER)
      expect(after[0], "the address it just moved to was dropped by the cap").toBe("http://moved-here:9")
    }),
  )
})

describe("the introduction edge survives housekeeping (honesty-ledger (y)/(dd))", () => {
  it.effect("🔴 a peer we have DEALT WITH outlives strangers when the table is full", () =>
    Effect.gen(function* () {
      const peers = yield* CommunityPeers.Service
      const ledger = yield* CommunityObservation.Service
      const doorman = mintIdentity().networkID

      const engaged = mintIdentity().networkID
      yield* peers.learn(engaged, ["http://203.0.113.9:4096"], "px", doorman)
      yield* ledger.recordFirstHand({
        subject: engaged,
        at: Date.now(),
        context: "asked",
        outcome: CommunityObservation.Outcome.ANSWERED,
      })

      for (let n = 0; n < CommunityPeers.MAX_PEERS + 20; n++) {
        const stranger = mintIdentity().networkID
        yield* peers.learn(stranger, [`http://203.0.113.${(n % 200) + 10}:${4100 + n}`], "px", doorman)
        yield* peers.seen(stranger)
      }

      const rows = yield* peers.list()
      expect(rows.length, "the table stays under its bound").toBeLessThanOrEqual(CommunityPeers.MAX_PEERS)
      const kept = rows.find((row) => row.networkID === engaged)
      expect(kept, "a peer we dealt with is not dropped for going quiet").toBeDefined()
      expect(kept?.introducedBy, "and its introduction edge comes with it").toBe(doorman)
    }),
  )
})
