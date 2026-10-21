import { afterEach, describe, expect } from "bun:test"
import { Effect } from "effect"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { CommunityPeers } from "@novaclaw/core/community/peers"
import { CommunitySearch } from "@novaclaw/core/community/search"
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
      CommunityPeers.node,
      CommunitySearch.node,
    ]),
  ),
)

afterEach(() => {
  CommunityConsent.resetGate()
})

describe("search asks the people the user actually trusts (finding 1.14)", () => {
  it.effect("🔴 an instance whose ONLY entry point is a contact still dials", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true, enabled: true }, { enabled: false })
      const contacts = yield* CommunityContacts.Service
      const peers = yield* CommunityPeers.Service
      const search = yield* CommunitySearch.Service

      const doorman = mintIdentity().networkID
      let asked = 0
      const server = Bun.serve({
        port: 0,
        fetch() {
          asked++
          return Response.json({ channels: [] })
        },
      })
      try {
        yield* contacts.add({
          networkID: doorman,
          petname: "the one who let us in",
          routes: [`http://127.0.0.1:${server.port}`],
          trust: 5,
        })
        expect((yield* peers.list()).length, "the peer table must be empty, or this proves nothing").toBe(0)

        yield* search.search("gguf 7b")
        expect(asked, "the one peer the user trusts is the one search must ask").toBeGreaterThan(0)
      } finally {
        server.stop(true)
      }
    }),
  )
})
