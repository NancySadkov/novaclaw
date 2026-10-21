import { describe, expect } from "bun:test"
import { generateKeyPairSync } from "node:crypto"
import { Effect } from "effect"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { CommunityObservation } from "@novaclaw/core/community/observation"
import { CommunitySuccession } from "@novaclaw/core/community/succession"
import { CommunityPeers } from "@novaclaw/core/community/peers"
import { Database } from "@novaclaw/core/database/database"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { testEffect } from "./lib/effect"
import { cosignedRotation, mintIdentity } from "./lib/community"


const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Database.node,
      InstanceIdentityStore.node,
      CommunityContacts.node,
      CommunityPeers.node,
      CommunitySuccession.node,
      CommunityObservation.node,
    ]),
  ),
)

const stranger = () => {
  const { publicKey } = generateKeyPairSync("ed25519")
  const raw = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(12)
  return `nid_${raw.toString("base64url")}`
}

describe("forget means forget", () => {
  it.effect("🔴 the DEALINGS go with the contact, not just the address", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const peers = yield* CommunityPeers.Service
      const ledger = yield* CommunityObservation.Service
      const peer = stranger()

      yield* peers.learn(peer, ["http://127.0.0.1:4"], "lan")
      yield* contacts.add({ networkID: peer, petname: "someone", routes: ["http://127.0.0.1:4"] })
      yield* ledger.recordFirstHand({ subject: peer, at: 1_000, context: "asked", outcome: "answered" })
      yield* ledger.recordFirstHand({ subject: peer, at: 2_000, context: "asked", outcome: "refused" })

      expect((yield* ledger.about(peer)).length, "the fixture must have written something to forget").toBe(2)

      const forgotten = yield* contacts.forget(peer)
      expect(forgotten).toBe(true)

      expect(yield* ledger.about(peer), "forgetting a peer must take the dossier with it").toEqual([])
    }),
  )

  it.effect("⚠️ and the control: an untouched peer's dealings SURVIVE", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const ledger = yield* CommunityObservation.Service
      const kept = stranger()
      const dropped = stranger()

      for (const peer of [kept, dropped]) {
        yield* contacts.add({ networkID: peer, routes: ["http://127.0.0.1:4"] })
        yield* ledger.recordFirstHand({ subject: peer, at: 1_000, context: "asked", outcome: "answered" })
      }

      yield* contacts.forget(dropped)
      expect((yield* ledger.about(kept)).length, "forgetting one peer must not touch another's").toBe(1)
    }),
  )
})

describe("forget reaches every store that remembers them (1.17)", () => {
  it.effect("🔴 the succession chain goes too — we stop publishing their key history", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const successions = yield* CommunitySuccession.Store
      const first = mintIdentity()
      const second = mintIdentity()
      const third = mintIdentity()

      yield* contacts.add({ networkID: first.networkID, petname: "someone" })
      expect(yield* successions.remember(cosignedRotation(first, second))).toBe(true)
      expect(yield* successions.remember(cosignedRotation(second, third))).toBe(true)
      yield* contacts.followAll(yield* successions.known())

      expect(yield* contacts.forget(third.networkID)).toBe(true)

      expect(yield* successions.known()).toEqual([])
      expect(yield* contacts.get(first.networkID)).toBeUndefined()
      expect(yield* contacts.get(third.networkID)).toBeUndefined()
    }),
  )

  it.effect("🔴 a dealing attached through the SUCCESSION table is forgotten with them", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const ledger = yield* CommunityObservation.Service
      const peers = yield* CommunityPeers.Service
      const successions = yield* CommunitySuccession.Store
      const before = mintIdentity()
      const after = mintIdentity()

      yield* peers.learn(before.networkID, ["https://peer.example"], "lan")
      yield* ledger.record({ subject: before.networkID, at: 1_000, context: "delivery", outcome: "missed" })
      expect(yield* successions.remember(cosignedRotation(before, after))).toBe(true)
      yield* contacts.add({ networkID: after.networkID, petname: "the same person, new key" })

      expect(yield* ledger.about(after.networkID)).toHaveLength(1)
      expect(yield* contacts.forget(after.networkID)).toBe(true)
      expect(yield* ledger.about(after.networkID)).toEqual([])
      expect(yield* ledger.about(before.networkID)).toEqual([])
    }),
  )

  it.effect("🔴 a peer we never ADDED can be forgotten — they are the population the ledger is for", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const ledger = yield* CommunityObservation.Service
      const peers = yield* CommunityPeers.Service
      const stranger = mintIdentity()

      yield* peers.learn(stranger.networkID, ["https://stranger.example"], "px")
      yield* ledger.record({ subject: stranger.networkID, at: 1_000, context: "asked", outcome: "refused" })
      expect(yield* contacts.get(stranger.networkID), "not a contact, by construction").toBeUndefined()

      expect(yield* contacts.forget(stranger.networkID)).toBe(true)
      expect(yield* ledger.about(stranger.networkID)).toEqual([])
    }),
  )

  it.effect("⚠️ and the control: forgetting somebody unknown is still false", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      expect(yield* contacts.forget(mintIdentity().networkID)).toBe(false)
    }),
  )
})
