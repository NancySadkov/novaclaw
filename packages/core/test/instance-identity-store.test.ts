import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { InstanceIdentityTable } from "@novaclaw/core/instance-identity/sql"
import { testEffect } from "./lib/effect"


const it = testEffect(LayerNode.compile(LayerNode.group([Database.node, InstanceIdentityStore.node])))

describe("InstanceIdentityStore", () => {
  it.effect("mints a keypair on first read, with no seed step", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      const identity = yield* store.identity()
      expect(identity.id).toStartWith("ins_")
      expect(identity.networkID).toStartWith("nid_")
      expect(identity.publicKey).toHaveLength(32)

      expect((yield* store.identity()).networkID).toBe(identity.networkID)
      expect(yield* store.get()).toBe(identity.id)
    }),
  )

  it.effect("a signature verifies against the network id — that is the whole point", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      const identity = yield* store.identity()
      const message = new TextEncoder().encode("channel:#NovaClaw|hello")
      const signature = yield* store.sign(message)
      expect(InstanceIdentityStore.verifySignature(identity.networkID, message, signature)).toBe(true)

      const tampered = new TextEncoder().encode("channel:#NovaClaw|hellp")
      expect(InstanceIdentityStore.verifySignature(identity.networkID, tampered, signature)).toBe(false)

      const stranger = `nid_${Buffer.alloc(32, 7).toString("base64url")}`
      expect(InstanceIdentityStore.verifySignature(stranger, message, signature)).toBe(false)
    }),
  )

  it.effect("hostile nonsense returns false rather than throwing", () =>
    Effect.gen(function* () {
      const signature = Buffer.alloc(64)
      const message = new TextEncoder().encode("x")
      for (const peer of ["", "nid_", "not-an-id", "nid_!!!!", `nid_${Buffer.alloc(8).toString("base64url")}`])
        expect(InstanceIdentityStore.verifySignature(peer, message, signature)).toBe(false)
    }),
  )

  it.effect("🔴 an instance that predates the keypair is BACKFILLED, not left keyless", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* db.delete(InstanceIdentityTable).run()
      yield* db.insert(InstanceIdentityTable).values({ id: "ins_legacy" }).run()

      const store = yield* InstanceIdentityStore.Service
      const identity = yield* store.identity()
      expect(identity.publicKey).toHaveLength(32)
      expect(identity.id).toBe("ins_legacy")

      const message = new TextEncoder().encode("after backfill")
      expect(InstanceIdentityStore.verifySignature(identity.networkID, message, yield* store.sign(message))).toBe(true)
    }),
  )

  it.effect("a backup round-trips onto a fresh instance — the disk-died case", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      const original = yield* store.identity()
      const backup = yield* store.backup()
      const message = new TextEncoder().encode("signed before the disk died")

      const { db } = yield* Database.Service
      yield* db.delete(InstanceIdentityTable).run()

      const restored = yield* store.restore(backup)
      expect(restored.networkID).toBe(original.networkID)
      expect(InstanceIdentityStore.verifySignature(original.networkID, message, yield* store.sign(message))).toBe(true)
    }),
  )

  it.effect("🔴 restoring over a live identity needs `replace` — silence would orphan every contact", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      yield* store.identity()
      const valid = yield* store.backup()

      const refused = yield* store.restore(valid).pipe(Effect.flip)
      expect(refused.message).toContain("already has an identity")

      const replaced = yield* store.restore(valid, { replace: true })
      expect(replaced.networkID).toBe(valid.networkID)
    }),
  )

  it.effect("🔴 a backup whose key does not match its claimed id is REFUSED", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      const real = yield* store.backup()
      const { db } = yield* Database.Service
      yield* db.delete(InstanceIdentityTable).run()

      const lying = { ...real, networkID: `nid_${Buffer.alloc(32, 5).toString("base64url")}` }
      const refused = yield* store.restore(lying).pipe(Effect.flip)
      expect(refused.message).toContain("does not match")

      const truncated = { ...real, secretKey: Buffer.alloc(8).toString("base64url") }
      expect((yield* store.restore(truncated).pipe(Effect.flip)).message).toContain("32 bytes")

      const future = { ...real, version: 2 as unknown as 1 }
      expect((yield* store.restore(future).pipe(Effect.flip)).message).toContain("version 1")
    }),
  )

  it.effect("the identity secret is stored in the clear, and the public half still matches", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      const identity = yield* store.identity()
      const { db } = yield* Database.Service
      const row = yield* db.select().from(InstanceIdentityTable).get()

      expect(Buffer.from(row?.secret_key ?? "", "base64url")).toHaveLength(32)
      expect(row?.secret_key).toBe((yield* store.backup()).secretKey)
      expect(row?.public_key).toBe(identity.publicKey.toString("base64url"))
    }),
  )
})
