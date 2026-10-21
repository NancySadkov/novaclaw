import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { CommunitySeal } from "@novaclaw/core/community/seal"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { testEffect } from "./lib/effect"


const PAIR_ENDS = { from: "nid_alice", to: "nid_bob" } as const
const PAIR = CommunitySeal.envelopeAAD(PAIR_ENDS.from, PAIR_ENDS.to)

describe("CommunitySeal", () => {
  test("a sealed message opens for its recipient, and for nobody else", () => {
    const alice = CommunitySeal.generate()
    const bob = CommunitySeal.generate()
    const eve = CommunitySeal.generate()

    const envelope = CommunitySeal.seal(bob.publicKey, "meet me at the usual place", PAIR)!
    expect(envelope).toBeDefined()

    expect(CommunitySeal.unseal(bob.secretKey, envelope, PAIR)).toBe("meet me at the usual place")
    expect(CommunitySeal.unseal(eve.secretKey, envelope, PAIR)).toBeUndefined()
    expect(CommunitySeal.unseal(alice.secretKey, envelope, PAIR)).toBeUndefined()
  })

  test("🔴 the ciphertext is never the plaintext, and never repeats", () => {
    const bob = CommunitySeal.generate()
    const secret = "the same words twice"
    const first = CommunitySeal.seal(bob.publicKey, secret, PAIR)!
    const second = CommunitySeal.seal(bob.publicKey, secret, PAIR)!

    expect(first.ct).not.toBe(second.ct)
    expect(first.iv).not.toBe(second.iv)
    expect(first.epk).not.toBe(second.epk)
    expect(CommunitySeal.unseal(bob.secretKey, first, PAIR)).toBe(secret)
    expect(CommunitySeal.unseal(bob.secretKey, second, PAIR)).toBe(secret)

    const wire = JSON.stringify(first)
    expect(wire).not.toContain(secret)
    expect(Buffer.from(first.ct, "base64url").toString("utf8")).not.toContain("same words")
  })

  test("🔴 ANY tampering is refused — the tag is verified, not decoration", () => {
    const bob = CommunitySeal.generate()
    const envelope = CommunitySeal.seal(bob.publicKey, "transfer approved", PAIR)!

    const flip = (value: string) => {
      const raw = Buffer.from(value, "base64url")
      raw[0] = raw[0]! ^ 0x01
      return raw.toString("base64url")
    }

    for (const broken of [
      { ...envelope, ct: flip(envelope.ct) },
      { ...envelope, iv: flip(envelope.iv) },
      { ...envelope, epk: flip(envelope.epk) },
      { ...envelope, ct: Buffer.from(envelope.ct, "base64url").subarray(0, 8).toString("base64url") },
      { ...envelope, ct: "", iv: "", epk: "" },
    ])
      expect(CommunitySeal.unseal(bob.secretKey, broken, PAIR)).toBeUndefined()

    expect(CommunitySeal.unseal(bob.secretKey, envelope, PAIR)).toBe("transfer approved")
  })

  test("🔴 malformed keys are refused rather than thrown on — a peer is untrusted input", () => {
    const bob = CommunitySeal.generate()
    for (const bad of [
      "",
      "!!!!",
      "short",
      Buffer.alloc(31).toString("base64url"),
      Buffer.alloc(64).toString("base64url"),
    ]) {
      expect(CommunitySeal.seal(bad, "hello", PAIR)).toBeUndefined()
      expect(CommunitySeal.unseal(bad, CommunitySeal.seal(bob.publicKey, "hello", PAIR)!, PAIR)).toBeUndefined()
    }
    expect(CommunitySeal.parsePublic(bob.publicKey)).toBeDefined()
    expect(CommunitySeal.parsePublic("not-a-key")).toBeUndefined()
  })

  test("keys are the right shape, and every generation differs", () => {
    const first = CommunitySeal.generate()
    const second = CommunitySeal.generate()
    for (const key of [first.publicKey, first.secretKey, second.publicKey, second.secretKey])
      expect(Buffer.from(key, "base64url")).toHaveLength(32)
    expect(first.publicKey).not.toBe(second.publicKey)
    expect(first.secretKey).not.toBe(second.secretKey)
    expect(first.secretKey).not.toBe(first.publicKey)
  })

  test("survives an empty body and a large one", () => {
    const bob = CommunitySeal.generate()
    expect(CommunitySeal.unseal(bob.secretKey, CommunitySeal.seal(bob.publicKey, "", PAIR)!, PAIR)).toBe("")
    const long = "🔴".repeat(20_000)
    expect(CommunitySeal.unseal(bob.secretKey, CommunitySeal.seal(bob.publicKey, long, PAIR)!, PAIR)).toBe(long)
  })
})

const it = testEffect(LayerNode.compile(LayerNode.group([Database.node, InstanceIdentityStore.node])))

describe("the published sealing key", () => {
  it.effect("🔴 is SIGNED by the identity, so it cannot be substituted", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      const me = (yield* store.identity()).networkID
      const published = yield* store.sealingKey()

      expect(InstanceIdentityStore.verifySealingKey(me, published.publicKey, published.signature)).toBe(true)

      const attacker = CommunitySeal.generate()
      expect(InstanceIdentityStore.verifySealingKey(me, attacker.publicKey, published.signature)).toBe(false)
      const other = `nid_${Buffer.alloc(32, 3).toString("base64url")}`
      expect(InstanceIdentityStore.verifySealingKey(other, published.publicKey, published.signature)).toBe(false)

      for (const broken of ["", "!!!!", Buffer.alloc(63).toString("base64url")])
        expect(InstanceIdentityStore.verifySealingKey(me, published.publicKey, broken)).toBe(false)
    }).pipe(),
  )

  it.effect("🔴 is STABLE — a second call must not mint a second key", () =>
    Effect.gen(function* () {
      const store = yield* InstanceIdentityStore.Service
      const first = yield* store.sealingKey()
      const second = yield* store.sealingKey()
      expect(second.publicKey).toBe(first.publicKey)

      const envelope = CommunitySeal.seal(first.publicKey, "for your eyes only", PAIR)!
      expect(yield* store.openSealed(envelope, PAIR_ENDS)).toBe("for your eyes only")

      const stranger = CommunitySeal.generate()
      expect(
        yield* store.openSealed(CommunitySeal.seal(stranger.publicKey, "not for us", PAIR)!, PAIR_ENDS),
      ).toBeUndefined()
    }).pipe(),
  )
})

describe("a recipient key we cannot agree with is REFUSED, never thrown (finding 1.12)", () => {
  test("🔴 a small-order point parses, carries a valid signature, and seals to nothing", () => {
    for (const degenerate of [
      Buffer.alloc(32, 0),
      Buffer.from("0100000000000000000000000000000000000000000000000000000000000000", "hex"),
      Buffer.from("e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800", "hex"),
    ]) {
      const key = degenerate.toString("base64url")
      expect(() => CommunitySeal.seal(key, "hello", PAIR)).not.toThrow()
      expect(CommunitySeal.seal(key, "hello", PAIR)).toBeUndefined()
    }

    const honest = CommunitySeal.generate()
    expect(CommunitySeal.seal(honest.publicKey, "hello", PAIR)).toBeDefined()
  })
})

describe("an envelope is bound to its PAIR, not just its recipient (finding 1.8)", () => {
  test("🔴 re-signing somebody else's ciphertext under a new sender does not open", () => {
    const bob = CommunitySeal.generate()
    const alice = { networkID: "nid_alice" }
    const carol = { networkID: "nid_carol" }

    const envelope = CommunitySeal.seal(
      bob.publicKey,
      "ALICE'S SECRET: the meeting moved to Tuesday",
      CommunitySeal.envelopeAAD(alice.networkID, "nid_bob"),
    )!

    expect(CommunitySeal.unseal(bob.secretKey, envelope, CommunitySeal.envelopeAAD(alice.networkID, "nid_bob"))).toBe(
      "ALICE'S SECRET: the meeting moved to Tuesday",
    )

    expect(
      CommunitySeal.unseal(bob.secretKey, envelope, CommunitySeal.envelopeAAD(carol.networkID, "nid_bob")),
      "a forwarded envelope must not open under a new sender",
    ).toBeUndefined()

    expect(
      CommunitySeal.unseal(bob.secretKey, envelope, CommunitySeal.envelopeAAD(alice.networkID, "nid_carol")),
    ).toBeUndefined()
  })

  test("the AAD is unambiguous — two pairs cannot spell the same bytes", () => {
    expect(CommunitySeal.envelopeAAD("ab", "c").equals(CommunitySeal.envelopeAAD("a", "bc"))).toBe(false)
  })
})
