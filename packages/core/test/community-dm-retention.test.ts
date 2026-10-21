import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { CommunityDirect } from "@novaclaw/core/community/dm"
import { CommunityDirectMessageTable } from "@novaclaw/core/community/dm.sql"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { testEffect } from "./lib/effect"


const it = testEffect(
  LayerNode.compile(
    LayerNode.group([Database.node, InstanceIdentityStore.node, CommunityContacts.node, CommunityDirect.node]),
  ),
)

const identity = (fill: number) => `nid_${Buffer.alloc(32, fill).toString("base64url")}`

const stranger = (index: number) => {
  const key = Buffer.alloc(32)
  key.writeUInt32BE(index + 1, 0)
  return `nid_${key.toString("base64url")}`
}

describe("CommunityDirect retention", () => {
  it.effect("🔴 a flood is BOUNDED, and cannot push out the conversation the user cares about", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const contacts = yield* CommunityContacts.Service
      const direct = yield* CommunityDirect.Service
      const store = yield* InstanceIdentityStore.Service

      const friend = identity(1)
      yield* contacts.add({ networkID: friend, petname: "a real friend" }).pipe(Effect.orDie)

      yield* db
        .insert(CommunityDirectMessageTable)
        .values({
          id: "the-one-that-matters",
          peer: friend,
          direction: "in",
          body: "the message that must survive",
          claimed_at: 1,
          received_at: 1,
          signature: "x",
        })
        .run()
        .pipe(Effect.orDie)

      const flood = CommunityDirect.MAX_DIRECT_MESSAGES + CommunityDirect.PRUNE_SLACK + 200
      for (let start = 0; start < flood; start += 500) {
        const rows = Array.from({ length: Math.min(500, flood - start) }, (_, offset) => {
          const index = start + offset
          return {
            id: `flood-${index}`,
            peer: stranger(index),
            direction: "in" as const,
            body: "spam",
            claimed_at: 1000 + index,
            received_at: 1000 + index,
            signature: "x",
          }
        })
        yield* db.insert(CommunityDirectMessageTable).values(rows).run().pipe(Effect.orDie)
      }

      const sealing = yield* store.sealingKey()
      const me = (yield* store.identity()).networkID
      const composed = yield* direct.compose({
        to: me,
        sealingKey: sealing.publicKey,
        sealingSignature: sealing.signature,
        body: "a note to self",
      })
      expect("stored" in composed).toBe(true)

      const total = yield* db.$count(CommunityDirectMessageTable).pipe(Effect.orDie)
      expect(total).toBeLessThanOrEqual(CommunityDirect.MAX_DIRECT_MESSAGES)

      const kept = yield* direct.history(friend)
      expect(kept.map((message) => message.body)).toEqual(["the message that must survive"])

      expect(total).toBeGreaterThan(CommunityDirect.MAX_DIRECT_MESSAGES / 2)
    }).pipe(),
  )

  it.effect("🔴 the conversation list is ordered by RECENCY, not by whatever the engine returns", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const direct = yield* CommunityDirect.Service
      const oldest = identity(1)
      const middle = identity(2)
      const newest = identity(3)

      for (const [peer, at] of [
        [middle, 200],
        [oldest, 100],
        [newest, 300],
      ] as const)
        yield* db
          .insert(CommunityDirectMessageTable)
          .values({
            id: `m-${peer}-${at}`,
            peer,
            direction: "in",
            body: "x",
            claimed_at: 999_999,
            received_at: at,
            signature: "x",
          })
          .run()
          .pipe(Effect.orDie)

      expect(yield* direct.conversations()).toEqual([newest, middle, oldest])

      yield* db
        .insert(CommunityDirectMessageTable)
        .values({
          id: "m-revive",
          peer: oldest,
          direction: "in",
          body: "x",
          claimed_at: 1,
          received_at: 400,
          signature: "x",
        })
        .run()
        .pipe(Effect.orDie)
      expect(yield* direct.conversations()).toEqual([oldest, newest, middle])

      expect((yield* direct.conversations())[0]).toBe(oldest)
    }).pipe(),
  )
})
