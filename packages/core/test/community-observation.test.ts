import { generateKeyPairSync, sign as nodeSign } from "node:crypto"
import { describe, expect } from "bun:test"
import { eq, sql } from "drizzle-orm"
import { Effect } from "effect"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { CommunityObservation } from "@novaclaw/core/community/observation"
import { CommunityPeers } from "@novaclaw/core/community/peers"
import { CommunitySuccession } from "@novaclaw/core/community/succession"
import { CommunitySuccessionTable } from "@novaclaw/core/community/sql"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { testEffect } from "./lib/effect"
import { cosignedRotation, mintIdentity, type MintedIdentity } from "./lib/community"


const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Database.node,
      InstanceIdentityStore.node,
      CommunitySuccession.node,
      CommunityContacts.node,
      CommunityPeers.node,
      CommunityObservation.node,
    ]),
  ),
)

const stranger = mintIdentity

const rotation = (from: MintedIdentity, to: MintedIdentity, at = Date.now()) => cosignedRotation(from, to, at)

let port = 20_000
const met = (peers: CommunityPeers.Interface, networkID: string) =>
  peers.learn(networkID, [`http://127.0.0.1:${++port}`], "lan")

describe("CommunityObservation", () => {
  it.effect("a dealing goes in and comes back out", () =>
    Effect.gen(function* () {
      const ledger = yield* CommunityObservation.Service
      const peers = yield* CommunityPeers.Service
      const peer = stranger().networkID
      yield* met(peers, peer)

      yield* ledger.record({
        subject: peer,
        at: 1_000,
        context: "news",
        outcome: "contradicted",
        note: "claimed the bridge was down; two peers who were there said otherwise",
        about: "msg_123",
      })

      const dealings = yield* ledger.about(peer)
      expect(dealings.length).toBe(1)
      expect(dealings[0]!.context).toBe("news")
      expect(dealings[0]!.outcome).toBe("contradicted")
      expect(dealings[0]!.at).toBe(1_000)
      expect(dealings[0]!.about).toBe("msg_123")
    }),
  )

  it.effect("🔴 the record follows the PERSON through a rotation, asked by either key", () =>
    Effect.gen(function* () {
      const ledger = yield* CommunityObservation.Service
      const peers = yield* CommunityPeers.Service
      const successions = yield* CommunitySuccession.Store
      const before = stranger()
      const after = stranger()
      yield* met(peers, before.networkID)
      yield* met(peers, after.networkID)

      yield* ledger.record({ subject: before.networkID, at: 1_000, context: "delivery", outcome: "kept" })
      expect(yield* successions.remember(rotation(before, after))).toBe(true)
      yield* ledger.record({ subject: after.networkID, at: 2_000, context: "delivery", outcome: "missed" })

      const byNew = yield* ledger.about(after.networkID)
      expect(byNew.length).toBe(2)
      expect(byNew.map((entry) => entry.outcome)).toEqual(["missed", "kept"])

      const byOld = yield* ledger.about(before.networkID)
      expect(byOld.length).toBe(2)
    }),
  )

  it.effect("🔴 the chain outlives the record, for a peer who is NOT a contact", () =>
    Effect.gen(function* () {
      const ledger = yield* CommunityObservation.Service
      const peers = yield* CommunityPeers.Service
      const successions = yield* CommunitySuccession.Store
      const contacts = yield* CommunityContacts.Service
      const before = stranger()
      const after = stranger()
      yield* met(peers, before.networkID)

      yield* ledger.record({ subject: before.networkID, at: 1_000, context: "delivery", outcome: "missed" })
      expect(yield* successions.remember(rotation(before, after))).toBe(true)

      expect(yield* contacts.get(before.networkID)).toBeUndefined()
      expect(yield* contacts.get(after.networkID)).toBeUndefined()

      for (let index = 0; index < CommunitySuccession.MAX_STATEMENTS + 50; index++) {
        const noise = stranger()
        yield* successions.remember(rotation(noise, stranger()))
      }

      const dealings = yield* ledger.about(after.networkID)
      expect(dealings.length).toBe(1)
      expect(dealings[0]!.outcome).toBe("missed")
    }),
  )

  it.effect("⚠️ the pin is load-bearing: an UNOBSERVED link does evict", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const successions = yield* CommunitySuccession.Store
      const before = stranger()
      const after = stranger()

      expect(yield* successions.remember(rotation(before, after))).toBe(true)
      for (let index = 0; index < CommunitySuccession.MAX_STATEMENTS + 50; index++) {
        const noise = stranger()
        yield* successions.remember(rotation(noise, stranger()))
      }

      const surviving = yield* db
        .select()
        .from(CommunitySuccessionTable)
        .where(eq(CommunitySuccessionTable.network_id, before.networkID))
        .all()
      expect(surviving.length).toBe(0)
    }),
  )

  it.effect("🔴 a dealing we PERFORMED is recorded even with a total stranger", () =>
    Effect.gen(function* () {
      const ledger = yield* CommunityObservation.Service
      const contacts = yield* CommunityContacts.Service
      const asker = stranger().networkID

      expect(
        yield* ledger.record({ subject: asker, at: 1_000, context: "answer", outcome: "answered" }),
      ).toBeUndefined()

      const id = yield* ledger.recordFirstHand({ subject: asker, at: 2_000, context: "answer", outcome: "answered" })
      expect(id).toBeTruthy()
      expect((yield* ledger.about(asker)).length).toBe(1)

      expect(yield* contacts.get(asker)).toBeUndefined()
    }),
  )

  it.effect("🔴 recording a dealing never introduces anyone", () =>
    Effect.gen(function* () {
      const ledger = yield* CommunityObservation.Service
      const contacts = yield* CommunityContacts.Service
      const peers = yield* CommunityPeers.Service
      const peer = stranger().networkID
      yield* met(peers, peer)
      const before = yield* contacts.list()

      yield* ledger.record({ subject: peer, at: 1_000, context: "delivery", outcome: "kept" })
      yield* ledger.record({ subject: peer, at: 2_000, context: "news", outcome: "confirmed" })
      yield* ledger.record({ subject: peer, at: 3_000, context: "trade", outcome: "paid" })

      expect(yield* contacts.get(peer)).toBeUndefined()
      expect((yield* contacts.list()).length).toBe(before.length)
      expect((yield* ledger.about(peer)).length).toBe(3)
    }),
  )

  it.effect("no verdict is stored — only dealings", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const columns = yield* db.all<{ name: string }>(sql`PRAGMA table_info(community_observation)`)
      const names = columns.map((column) => column.name)
      for (const forbidden of ["score", "weight", "stake", "confidence", "trust", "rating"]) {
        expect(names).not.toContain(forbidden)
      }
    }),
  )
})
