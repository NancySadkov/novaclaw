import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { CommunitySuccession } from "@novaclaw/core/community/succession"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { testEffect } from "./lib/effect"


const it = testEffect(LayerNode.compile(LayerNode.group([Database.node, CommunityContacts.node])))

const identity = (fill: number) => `nid_${Buffer.alloc(32, fill).toString("base64url")}`

describe("CommunityContacts", () => {
  it.effect("🔴 the user's declared TRUST is stored, clamped, and never cleared by accident", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const who = identity(0x51)

      yield* contacts.add({ networkID: who, petname: "the doorman", trust: 4 })
      expect((yield* contacts.get(who))?.trust).toBe(4)

      yield* contacts.add({ networkID: who, petname: "renamed" })
      expect((yield* contacts.get(who))?.trust).toBe(4)

      yield* contacts.add({ networkID: who, trust: 9 })
      expect((yield* contacts.get(who))?.trust).toBe(5)
      yield* contacts.add({ networkID: who, trust: -3 })
      expect((yield* contacts.get(who))?.trust).toBe(1)
    }),
  )

  it.effect("⚠️ an UNRATED contact is unrated, not trusted zero", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const who = identity(0x52)

      yield* contacts.add({ networkID: who })
      expect((yield* contacts.get(who))?.trust).toBeUndefined()
    }),
  )

  it.effect("a contact keeps its routes, because an id alone cannot be dialled", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const peer = identity(1)
      const added = yield* contacts.add({
        networkID: peer,
        petname: "spark",
        routes: ["/ip4/192.168.178.40/udp/4242/quic-v1"],
      })
      expect(added.networkID).toBe(peer)
      expect(added.routes).toEqual(["/ip4/192.168.178.40/udp/4242/quic-v1"])
      expect(added.blocked).toBe(false)
      expect((yield* contacts.list()).map((c) => c.petname)).toEqual(["spark"])
    }),
  )

  it.effect("🔴 an id that is not a public key is REFUSED", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      for (const bogus of ["alice", "nid_", "nid_!!!!", `nid_${Buffer.alloc(8).toString("base64url")}`]) {
        const error = yield* contacts.add({ networkID: bogus }).pipe(Effect.flip)
        expect(error.message).toContain("Not a network identity")
      }
      expect(yield* contacts.list()).toEqual([])
    }),
  )

  it.effect("🔴 `observe` repairs a KNOWN peer's route and cannot invent a new contact", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const known = identity(2)
      const stranger = identity(3)
      yield* contacts.add({ networkID: known, routes: ["/ip4/10.0.0.1/udp/1/quic-v1"] })

      expect(yield* contacts.observe(known, ["/ip4/10.0.0.9/udp/2/quic-v1"])).toBe(true)
      const updated = yield* contacts.get(known)
      expect(updated?.routes).toEqual(["/ip4/10.0.0.9/udp/2/quic-v1"])
      expect(updated?.lastSeenAt).toBeGreaterThan(0)

      expect(yield* contacts.observe(stranger, ["/ip4/10.0.0.5/udp/3/quic-v1"])).toBe(false)
      expect(yield* contacts.get(stranger)).toBeUndefined()
    }),
  )

  it.effect("re-adding a known peer updates it without wiping what you knew", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const peer = identity(4)
      yield* contacts.add({ networkID: peer, petname: "old", routes: ["/ip4/10.0.0.1/udp/1/quic-v1"] })
      yield* contacts.setBlocked(peer, true)

      yield* contacts.add({ networkID: peer, petname: "new" })
      const stored = yield* contacts.get(peer)
      expect(stored?.petname).toBe("new")
      expect(stored?.blocked).toBe(true)
      expect(stored?.routes).toEqual(["/ip4/10.0.0.1/udp/1/quic-v1"])
    }),
  )

  it.effect("🔴 bootstrap excludes the routeless and the blocked", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const usable = identity(5)
      const routeless = identity(6)
      const blocked = identity(7)
      yield* contacts.add({ networkID: usable, routes: ["/ip4/10.0.0.1/udp/1/quic-v1"] })
      yield* contacts.add({ networkID: routeless })
      yield* contacts.add({ networkID: blocked, routes: ["/ip4/10.0.0.2/udp/2/quic-v1"] })
      yield* contacts.setBlocked(blocked, true)

      const entries = (yield* contacts.bootstrap()).map((c) => c.networkID)
      expect(entries).toEqual([usable])
    }),
  )

  it.effect("🔴 following a rotation moves the entry and CARRIES THE BLOCK", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const store = yield* InstanceIdentityStore.Service
      const before = (yield* store.identity()).networkID

      yield* contacts.add({ networkID: before, petname: "noisy", routes: ["/ip4/10.0.0.1/udp/1/quic-v1"] })
      yield* contacts.setBlocked(before, true)
      yield* contacts.observe(before, ["/ip4/10.0.0.1/udp/1/quic-v1"])
      const seenBefore = (yield* contacts.get(before))?.lastSeenAt
      expect(seenBefore).toBeGreaterThan(0)

      const { statement, identity: after } = yield* store.rotate()
      expect(yield* contacts.follow(statement)).toBe(true)

      expect((yield* contacts.get(before))?.networkID).toBe(after.networkID)
      const moved = yield* contacts.get(after.networkID)
      expect(moved?.petname).toBe("noisy")
      expect(moved?.routes).toEqual(["/ip4/10.0.0.1/udp/1/quic-v1"])
      expect(moved?.blocked).toBe(true)
      expect(moved?.lastSeenAt).toBe(seenBefore)
    }).pipe(Effect.provide(InstanceIdentityStore.defaultLayer)),
  )

  it.effect("🔴 an unsigned claim, or one about a stranger, moves nothing", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const store = yield* InstanceIdentityStore.Service
      const known = (yield* store.identity()).networkID
      yield* contacts.add({ networkID: known, routes: ["/ip4/10.0.0.1/udp/1/quic-v1"] })

      const forged: CommunitySuccession.Statement = {
        predecessor: known,
        successor: `nid_${Buffer.alloc(32, 8).toString("base64url")}`,
        at: Date.now(),
        signature: Buffer.alloc(64).toString("base64url"),
        successorSignature: Buffer.alloc(64).toString("base64url"),
      }
      expect(yield* contacts.follow(forged)).toBe(false)
      expect(yield* contacts.get(known)).toBeDefined()

      const { statement } = yield* store.rotate()
      yield* contacts.forget(known)
      expect(yield* contacts.follow(statement)).toBe(false)
      expect(yield* contacts.list()).toEqual([])
    }).pipe(Effect.provide(InstanceIdentityStore.defaultLayer)),
  )

  it.effect("🔴 a block survives a LONG chain — rotating repeatedly is not an escape", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const store = yield* InstanceIdentityStore.Service

      const original = (yield* store.identity()).networkID
      yield* contacts.add({ networkID: original, petname: "shifty", routes: ["/ip4/10.0.0.1/udp/1/quic-v1"] })
      yield* contacts.setBlocked(original, true)

      const keys = [original]
      for (let round = 0; round < 8; round++) {
        const { statement, identity } = yield* store.rotate()
        expect(yield* contacts.follow(statement), `rotation ${round + 1} was not followed`).toBe(true)
        keys.push(identity.networkID)
      }
      const current = keys.at(-1)!

      const rows = yield* contacts.list()
      expect(rows.filter((row) => row.blocked)).toHaveLength(1)
      expect(rows[0]!.networkID).toBe(current)

      for (const key of keys) expect((yield* contacts.get(key))?.networkID, `${key} stopped resolving`).toBe(current)

      expect((yield* contacts.get(current))?.blocked).toBe(true)
      expect((yield* contacts.list())[0]!.formerIDs).toHaveLength(keys.length - 1)
    }).pipe(Effect.provide(InstanceIdentityStore.defaultLayer)),
  )

  it.effect("🔴 two rotations arriving OUT OF ORDER still land the contact on the current key", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const store = yield* InstanceIdentityStore.Service
      const original = (yield* store.identity()).networkID
      yield* contacts.add({ networkID: original, petname: "wanderer", routes: ["/ip4/10.0.0.1/udp/1/quic-v1"] })

      const first = yield* store.rotate()
      const second = yield* store.rotate()

      expect(yield* contacts.followAll([second.statement, first.statement])).toBe(1)

      const moved = yield* contacts.get(second.identity.networkID)
      expect(moved?.petname).toBe("wanderer")
      expect(moved?.routes).toEqual(["/ip4/10.0.0.1/udp/1/quic-v1"])
      const listed = yield* contacts.list()
      expect(listed.map((c) => c.networkID)).toEqual([second.identity.networkID])
      expect(listed[0]!.formerIDs).toEqual([first.identity.networkID, original])
      for (const old of [original, first.identity.networkID])
        expect((yield* contacts.get(old))?.networkID).toBe(second.identity.networkID)

      expect(yield* contacts.forget(original)).toBe(true)
      expect(yield* contacts.get(second.identity.networkID)).toBeUndefined()
      expect(yield* contacts.list()).toEqual([])
    }).pipe(Effect.provide(InstanceIdentityStore.defaultLayer)),
  )

  it.effect("🔴 a chain with a MISSING link stops at the last proven key", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const store = yield* InstanceIdentityStore.Service
      const original = (yield* store.identity()).networkID
      yield* contacts.add({ networkID: original, routes: ["/ip4/10.0.0.1/udp/1/quic-v1"] })

      const first = yield* store.rotate()
      const second = yield* store.rotate()
      expect(yield* contacts.followAll([second.statement])).toBe(0)
      expect(yield* contacts.get(original)).toBeDefined()

      expect(yield* contacts.followAll([second.statement, first.statement])).toBe(1)
      expect(yield* contacts.get(second.identity.networkID)).toBeDefined()
    }).pipe(Effect.provide(InstanceIdentityStore.defaultLayer)),
  )

  it.effect("a contact's id round-trips as a verifiable key", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const identity_ = yield* InstanceIdentityStore.Service.pipe(Effect.flatMap((s) => s.identity()))
      yield* contacts.add({ networkID: identity_.networkID, routes: ["/ip4/127.0.0.1/udp/1/quic-v1"] })
      const stored = yield* contacts.get(identity_.networkID)
      expect(InstanceIdentityStore.parseNetworkID(stored!.networkID)).toHaveLength(32)
    }).pipe(Effect.provide(InstanceIdentityStore.defaultLayer)),
  )
})
