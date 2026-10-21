import { generateKeyPairSync, sign as nodeSign } from "node:crypto"
import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { CommunityMessage } from "@novaclaw/core/community/message"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { CommunitySuccession } from "@novaclaw/core/community/succession"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { testEffect } from "./lib/effect"
import { cosignedRotation, forgedRotation, mintIdentity } from "./lib/community"


const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Database.node,
      InstanceIdentityStore.node,
      CommunitySuccession.node,
      CommunityContacts.node,
    ]),
  ),
)

describe("CommunitySuccession", () => {
  it.effect("rotation mints a new identity and the OLD key vouches for it", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      const before = yield* store.identity()

      const { identity: after, statement } = yield* store.rotate()
      expect(after.networkID).not.toBe(before.networkID)
      expect(statement.predecessor).toBe(before.networkID)
      expect(statement.successor).toBe(after.networkID)
      expect(CommunitySuccession.verify(statement)).toBe(true)

      const message = yield* CommunityMessage.sign({ channel: "#NovaClaw", body: "after rotation" })
      expect(message.author).toBe(after.networkID)
      expect(CommunityMessage.verify(message)).toBe(true)

      expect(after.id).toBe(before.id)
    }),
  )

  it.effect("🔴 a peer follows the chain from the key it knew to the current one", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      const original = (yield* store.identity()).networkID
      const first = yield* store.rotate()
      const second = yield* store.rotate()

      expect(CommunitySuccession.resolve(original, [first.statement, second.statement])).toBe(second.identity.networkID)
      expect(CommunitySuccession.resolve(original, [second.statement, first.statement])).toBe(second.identity.networkID)
      expect(CommunitySuccession.resolve(original, [second.statement])).toBe(original)
    }),
  )

  it.effect("🔴 a stranger cannot staple their own statement onto a genuine chain", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      const original = (yield* store.identity()).networkID
      const real = yield* store.rotate()

      const hijack: CommunitySuccession.Statement = {
        predecessor: real.identity.networkID,
        successor: `nid_${Buffer.alloc(32, 9).toString("base64url")}`,
        at: Date.now(),
        signature: real.statement.signature,
        successorSignature: real.statement.successorSignature,
      }
      expect(CommunitySuccession.verify(hijack)).toBe(false)
      expect(CommunitySuccession.resolve(original, [real.statement, hijack])).toBe(real.identity.networkID)
    }),
  )

  it.effect("🔴 a succession cannot be replayed as a channel message, or the reverse", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      const { statement } = yield* store.rotate()

      const asMessage = {
        channel: statement.predecessor,
        author: statement.predecessor,
        at: statement.at,
        body: statement.successor,
        signature: statement.signature,
      }
      expect(CommunityMessage.verify(asMessage)).toBe(false)
    }),
  )

  it.effect("garbage and self-succession are refused", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      const { statement } = yield* store.rotate()

      const me = mintIdentity()
      const selfish = cosignedRotation(me, me)
      expect(CommunitySuccession.verify(selfish)).toBe(false)

      for (const broken of [
        { ...statement, signature: "" },
        { ...statement, signature: "!!!!" },
        { ...statement, successorSignature: "" },
        { ...statement, successorSignature: "!!!!" },
        { ...statement, successor: "alice" },
        { ...statement, at: Number.NaN },
        { ...statement, at: -1 },
        { ...statement, at: Number.MAX_SAFE_INTEGER + 2 },
        { ...statement, at: 1.5 },
      ])
        expect(CommunitySuccession.verify(broken)).toBe(false)

      expect(() => CommunitySuccession.verify({ ...statement, at: -1 })).not.toThrow()
    }),
  )
})

describe("the statement store is BOUNDED", () => {
  it.effect("🔴 a stranger cannot grow it for free", () =>
    Effect.gen(function* () {
      const store = yield* CommunitySuccession.Store
      const mint = mintIdentity

      for (let index = 0; index < CommunitySuccession.MAX_STATEMENTS + 40; index++) {
        const from = mint()
        const to = mint()
        const statement = cosignedRotation(from, to)
        expect(CommunitySuccession.verify(statement)).toBe(true)
        yield* store.remember(statement)
      }

      expect((yield* store.known()).length).toBeLessThanOrEqual(CommunitySuccession.MAX_STATEMENTS)
    }),
  )
})

describe("a succession needs BOTH keys (finding 1.4)", () => {
  it.effect("🔴 block transfer: a blocked attacker cannot hand their block to a stranger", () =>
    Effect.gen(function* () {
      const contacts = yield* CommunityContacts.Service
      const attacker = mintIdentity()
      const victim = mintIdentity()

      yield* contacts.add({ networkID: attacker.networkID, petname: "attacker" })
      yield* contacts.setBlocked(attacker.networkID, true)

      const forged = forgedRotation(attacker, victim.networkID)
      expect(CommunitySuccession.verify(forged)).toBe(false)
      expect(yield* contacts.follow(forged)).toBe(false)
      expect(yield* contacts.get(victim.networkID)).toBeUndefined()
      expect((yield* contacts.get(attacker.networkID))?.blocked).toBe(true)

      const real = cosignedRotation(attacker, victim)
      expect(CommunitySuccession.verify(real)).toBe(true)
      expect(yield* contacts.follow(real)).toBe(true)
      expect((yield* contacts.get(attacker.networkID))?.networkID).toBe(victim.networkID)
    }),
  )

  it.effect("🔴 reverse laundering: a fresh key cannot retire ITSELF into a trusted contact", () =>
    Effect.gen(function* () {
      const successions = yield* CommunitySuccession.Store
      const wolf = mintIdentity()
      const trusted = mintIdentity()

      const laundering = forgedRotation(wolf, trusted.networkID)
      expect(CommunitySuccession.verify(laundering)).toBe(false)
      expect(yield* successions.remember(laundering)).toBe(false)
      expect(yield* successions.known()).toEqual([])
    }),
  )

  it.effect("🔴 the chain will not walk through a half-signed link", () =>
    Effect.gen(function* () {
      const first = mintIdentity()
      const second = mintIdentity()
      const stolen = mintIdentity()

      const genuine = cosignedRotation(first, second)
      const stapled = forgedRotation(second, stolen.networkID)
      expect(CommunitySuccession.resolve(first.networkID, [genuine, stapled])).toBe(second.networkID)
    }),
  )
})
