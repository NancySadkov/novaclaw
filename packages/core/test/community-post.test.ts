import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { CommunityChannels } from "@novaclaw/core/community/channels"
import { CommunityMessage } from "@novaclaw/core/community/message"
import { CommunityPost } from "@novaclaw/core/community/post"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { Offline } from "@novaclaw/core/offline"
import { testEffect } from "./lib/effect"


const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Database.node,
      InstanceIdentityStore.node,
      Offline.node,
      CommunityChannels.node,
      CommunityPost.node,
    ]),
  ),
)

const CHANNEL = CommunityChannels.DEFAULT_CHANNEL

describe("CommunityPost", () => {
  it.effect("🔴 a post is KEPT even though nothing can deliver it", () =>
    Effect.gen(function* () {
      const channels = yield* CommunityChannels.Service
      const posts = yield* CommunityPost.Service
      yield* channels.join(CHANNEL)

      const result = yield* posts.post(CHANNEL, "first words")
      expect(result.stored).toBe(true)
      expect(result.delivered).toBe(false)

      const history = yield* channels.history(CHANNEL)
      expect(history.map((m) => m.body)).toEqual(["first words"])
      expect(CommunityMessage.verify(result.message)).toBe(true)
      expect(result.message.author).toBe(
        (yield* InstanceIdentityStore.Service.pipe(Effect.flatMap((s) => s.identity()))).networkID,
      )
    }),
  )

  it.effect("🔴 posting to a channel we never joined is REFUSED, not silently logged", () =>
    Effect.gen(function* () {
      const posts = yield* CommunityPost.Service
      const channels = yield* CommunityChannels.Service

      const result = yield* posts.post("#never-joined", "into nowhere")
      expect(result.stored).toBe(false)
      expect(result.delivered).toBe(false)
      expect(result.reason).toBe("not-subscribed")
      expect(yield* channels.history("#never-joined")).toEqual([])
    }),
  )

  it.effect("🔴 two posts of the SAME words in one millisecond collide — a known edge", () =>
    Effect.gen(function* () {
      const channels = yield* CommunityChannels.Service
      const posts = yield* CommunityPost.Service
      yield* channels.join(CHANNEL)

      const first = yield* posts.post(CHANNEL, "same breath")
      const second = yield* posts.post(CHANNEL, "same breath")
      expect(first.stored).toBe(true)

      const stored = yield* channels.history(CHANNEL)
      expect(stored.length).toBe(second.stored ? 2 : 1)
      if (!second.stored) expect(second.reason).toBe("duplicate")
    }),
  )
})
