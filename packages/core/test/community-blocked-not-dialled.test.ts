import { describe, expect } from "bun:test"
import { generateKeyPairSync } from "node:crypto"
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
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { testEffect } from "./lib/effect"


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

const stranger = () => {
  const { publicKey } = generateKeyPairSync("ed25519")
  const raw = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(12)
  return `nid_${raw.toString("base64url")}`
}

const DEAD = "http://127.0.0.1:4"

describe("a blocked peer is not dialled", () => {
  it.effect("🔴 asking a BLOCKED peer never reaches the wire", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: true })
      const contacts = yield* CommunityContacts.Service
      const peers = yield* CommunityPeers.Service
      const sync = yield* CommunitySync.Service
      const blocked = stranger()

      yield* peers.learn(blocked, [DEAD], "lan")
      yield* contacts.add({ networkID: blocked, routes: [DEAD] })
      yield* contacts.setBlocked(blocked, true)

      const asked = yield* sync.askPeer(blocked, "what happened today?")
      expect(asked.reason, "a blocked peer must yield NO route, not a failed dial").toBe("no-route")

      const sent = yield* sync.sendDirect(blocked, "hello")
      expect(sent.sent).toBe(false)
      expect(sent.reason, "a direct message to a blocked peer must not be attempted either").toBe("no-route")
    }),
  )

  it.effect("⚠️ and the control: an UNBLOCKED peer is dialled, so the assertion above can fail", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: true })
      const peers = yield* CommunityPeers.Service
      const sync = yield* CommunitySync.Service
      const ordinary = stranger()

      yield* peers.learn(ordinary, [DEAD], "lan")
      const asked = yield* sync.askPeer(ordinary, "what happened today?")
      expect(asked.reason, "an unblocked peer must be TRIED — unreachable, not route-less").toBe("unreachable")
    }),
  )
})
