import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { CommunityChannels } from "@novaclaw/core/community/channels"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { CommunitySearch } from "@novaclaw/core/community/search"
import { CommunityWork } from "@novaclaw/core/community/work"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { testEffect } from "./lib/effect"

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([Database.node, InstanceIdentityStore.node, CommunityChannels.node, CommunitySearch.node]),
  ),
)

const proven = (terms: string) => {
  const base = { id: `q-${terms}`, terms, ttl: 3, origin: `nid_${Buffer.alloc(32, 5).toString("base64url")}` }
  const nonce = CommunityWork.solve(CommunitySearch.workBytes(base))
  if (nonce === undefined) throw new Error("could not solve the query work")
  return { ...base, nonce }
}

describe("what a stranger's search can see", () => {
  it.effect("🔴 an UNLISTED room is never returned, even on its exact name", () =>
    Effect.gen(function* () {
      CommunityConsent.applied({ consented: true }, { enabled: false })
      const channels = yield* CommunityChannels.Service
      const search = yield* CommunitySearch.Service

      yield* channels.join("#published")
      yield* channels.setListed("#published", true)
      yield* channels.join("#kept-private")

      expect(yield* search.receive(proven("published"))).toEqual(["#published"])

      expect(yield* search.receive(proven("kept-private"))).toEqual([])
      expect(yield* search.receive(proven("kept"))).toEqual([])

      yield* channels.setListed("#published", false)
      expect(yield* search.receive(proven("published"))).toEqual([])
    }).pipe(),
  )
})
