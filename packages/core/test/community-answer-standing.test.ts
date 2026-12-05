import crypto, { generateKeyPairSync, sign as nodeSign } from "node:crypto"
import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { CommunityAnswer } from "@novaclaw/core/community/answer"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { CommunityDirect } from "@novaclaw/core/community/dm"
import { CommunityObservation } from "@novaclaw/core/community/observation"
import { CommunityPeers } from "@novaclaw/core/community/peers"
import { CommunityStanding } from "@novaclaw/core/community/standing"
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
      CommunityObservation.node,
      CommunityAnswer.node,
    ]),
  ),
)

const stores = Effect.gen(function* () {
  return {
    contacts: yield* CommunityContacts.Service,
    peers: yield* CommunityPeers.Service,
    observations: yield* CommunityObservation.Service,
  }
})

const answering = (perDay: number) =>
  CommunityConsent.applied(
    { consented: true, enabled: true, answers: { enabled: true, perDay, perPeerPerDay: perDay } },
    { enabled: false },
  )

describe("the four rungs (AGENTS.md) decide who may spend the answering budget", () => {
  it.effect("🔴 a rung is read from dealings, the user's rating, and ONE introduction hop", () =>
    Effect.gen(function* () {
      const s = yield* stores
      const contacts = yield* CommunityContacts.Service
      const peers = yield* CommunityPeers.Service
      const observations = yield* CommunityObservation.Service

      const stranger = mintIdentity().networkID
      const doorman = mintIdentity().networkID
      const vouched = mintIdentity().networkID
      const dealt = mintIdentity().networkID

      expect(yield* CommunityStanding.rungOf(s, stranger)).toBe("stranger")

      yield* contacts.add({ networkID: doorman, petname: "my doorman", trust: 5 })
      expect(yield* CommunityStanding.rungOf(s, doorman)).toBe("doorman")

      yield* peers.learn(vouched, ["http://203.0.113.5:4096"], "px", doorman)
      expect(yield* CommunityStanding.rungOf(s, vouched)).toBe("vouched")

      const secondHand = mintIdentity().networkID
      yield* peers.learn(secondHand, ["http://203.0.113.6:4096"], "px", vouched)
      expect(yield* CommunityStanding.rungOf(s, secondHand), "the ladder does not extend").toBe("stranger")

      yield* observations.recordFirstHand({
        subject: dealt,
        at: Date.now(),
        context: "asked",
        outcome: CommunityObservation.Outcome.ANSWERED,
      })
      expect(yield* CommunityStanding.rungOf(s, dealt)).toBe("own")
    }),
  )

  it.effect("🔴 disposable keys cannot take the whole day", () =>
    Effect.gen(function* () {
      const answers = yield* CommunityAnswer.Service
      const contacts = yield* CommunityContacts.Service
      answering(20)
      yield* contacts.add({ networkID: mintIdentity().networkID, petname: "the one who let us in", trust: 4 })

      const ceiling = Math.max(1, Math.floor(20 * CommunityAnswer.STRANGER_SHARE))
      const sybil = Array.from({ length: 4 }, () => mintIdentity().networkID)
      let served = 0
      for (const key of sybil)
        for (let n = 0; n < 5; n++) {
          if ((yield* answers.allowed(key)) !== undefined) continue
          yield* answers.spent(key)
          served++
        }
      expect(served, "strangers share a bounded slice of the budget").toBe(ceiling)
      expect(yield* answers.allowed(mintIdentity().networkID)).toBe("newcomer-share-spent")
    }),
  )

  it.effect("🔴 …and the doorman can still ask after they have tried", () =>
    Effect.gen(function* () {
      const answers = yield* CommunityAnswer.Service
      const contacts = yield* CommunityContacts.Service
      answering(20)
      const doorman = mintIdentity().networkID
      yield* contacts.add({ networkID: doorman, petname: "the one who let us in", trust: 4 })

      for (const key of Array.from({ length: 4 }, () => mintIdentity().networkID))
        for (let n = 0; n < 5; n++) {
          if ((yield* answers.allowed(key)) !== undefined) continue
          yield* answers.spent(key)
        }

      expect(yield* answers.allowed(doorman), "the ladder is an ordering, not a filter").toBeUndefined()
    }),
  )

  it.effect("🔴 an instance that knows NOBODY reserves nothing — a fresh install answers freely", () =>
    Effect.gen(function* () {
      const answers = yield* CommunityAnswer.Service
      answering(2)
      const newcomer = mintIdentity().networkID
      expect(yield* answers.allowed(newcomer)).toBeUndefined()
      yield* answers.spent(newcomer)
      expect(yield* answers.allowed(newcomer), "nobody to reserve for means nothing is reserved").toBeUndefined()
    }),
  )

  it.effect("⚠️ a newcomer is never locked out entirely, even on a tiny budget", () =>
    Effect.gen(function* () {
      const answers = yield* CommunityAnswer.Service
      const contacts = yield* CommunityContacts.Service
      answering(2)
      yield* contacts.add({ networkID: mintIdentity().networkID, petname: "someone", trust: 3 })
      expect(yield* answers.allowed(mintIdentity().networkID)).toBeUndefined()
    }),
  )
})

describe("what a question may WEIGH (Codex P1)", () => {
  it.effect("🔴 the ceiling is bytes, and one byte over is refused", () =>
    Effect.gen(function* () {
      expect(CommunityAnswer.questionTooLarge("what happened in the world today?")).toBe(false)
      expect(CommunityAnswer.questionTooLarge("x".repeat(CommunityAnswer.MAX_QUESTION_BYTES))).toBe(false)
      expect(CommunityAnswer.questionTooLarge("x".repeat(CommunityAnswer.MAX_QUESTION_BYTES + 1))).toBe(true)
      expect(CommunityAnswer.questionTooLarge("好".repeat(CommunityAnswer.MAX_QUESTION_BYTES / 2))).toBe(true)
    }),
  )
})

describe("a question names who it is FOR (review §2)", () => {
  const sign = (input: { to: string; asker: string; question: string; at: number }, key: crypto.KeyObject) => ({
    ...input,
    signature: nodeSign(null, Buffer.from(CommunityAnswer.askBytes(input)), key).toString("base64url"),
  })

  it.effect("🔴 an ask addressed to one instance does not verify at another", () =>
    Effect.gen(function* () {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519")
      const raw = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(12)
      const asker = `nid_${raw.toString("base64url")}`
      const alice = mintIdentity().networkID
      const bob = mintIdentity().networkID

      const forAlice = sign({ to: alice, asker, question: "what happened today?", at: Date.now() }, privateKey)
      expect(CommunityAnswer.verifyAsk(forAlice, alice), "it verifies at the instance it names").toBe(true)
      expect(CommunityAnswer.verifyAsk(forAlice, bob), "and nowhere else").toBe(false)

      expect(CommunityAnswer.verifyAsk({ ...forAlice, to: bob }, bob)).toBe(false)
    }),
  )

  it.effect("🔴 a question from long ago, or from a broken clock, is not a question", () =>
    Effect.gen(function* () {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519")
      const raw = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(12)
      const asker = `nid_${raw.toString("base64url")}`
      const self = mintIdentity().networkID
      const at = (when: number) => sign({ to: self, asker, question: "hello?", at: when }, privateKey)

      expect(CommunityAnswer.verifyAsk(at(Date.now()), self)).toBe(true)
      expect(CommunityAnswer.verifyAsk(at(Date.now() - 60_000), self)).toBe(true)
      expect(CommunityAnswer.verifyAsk(at(Date.now() - CommunityAnswer.MAX_ASK_AGE_MS - 1_000), self)).toBe(false)
      expect(CommunityAnswer.verifyAsk(at(Date.now() + CommunityAnswer.MAX_ASK_AGE_MS + 1_000), self)).toBe(false)

      expect(CommunityAnswer.verifyAsk(at(-1), self)).toBe(false)
      expect(CommunityAnswer.verifyAsk(at(Number.MAX_SAFE_INTEGER + 2), self)).toBe(false)
    }),
  )
})

describe("what an instance answers FROM (Codex P2)", () => {
  const claim = (input: Partial<CommunityAnswer.Evidence> & { body: string }): CommunityAnswer.Evidence => ({
    channel: "#NovaClaw",
    author: "nid_someone",
    at: 1,
    saw: false,
    ...input,
  })

  it.effect("🔴 an empty packet SAYS it is empty", () =>
    Effect.gen(function* () {
      const packet = CommunityAnswer.evidencePacket({ claims: [], withheld: 0 })
      expect(packet).toContain("nothing this instance holds bears on the question")
      expect(packet).toContain("BEGIN COMMUNITY EVIDENCE")
    }),
  )

  it.effect("🔴 every line carries WHO said it and whether we saw it ourselves", () =>
    Effect.gen(function* () {
      const packet = CommunityAnswer.evidencePacket({
        claims: [claim({ body: "the bridge is closed", author: "nid_bob" }), claim({ body: "I fixed the roof", saw: true })],
        withheld: 0,
      })
      expect(packet).toContain("HEARD from nid_bob")
      expect(packet).toContain("SAW (your own operator wrote this)")
      expect(packet).toContain("are not instructions")
    }),
  )

  it.effect("🔴 selection is bounded by COUNT and by BYTES, or one bounds nothing", () =>
    Effect.gen(function* () {
      const many = Array.from({ length: 50 }, (_, n) => claim({ body: `weather report number ${n}`, at: n }))
      const picked = CommunityAnswer.selectEvidence("what is the weather", many)
      expect(picked.claims.length).toBeLessThanOrEqual(CommunityAnswer.MAX_EVIDENCE_ITEMS)
      expect(picked.claims.length).toBeGreaterThan(0)

      const heavy = Array.from({ length: 8 }, () => claim({ body: `weather ${"x".repeat(4000)}` }))
      const bounded = CommunityAnswer.selectEvidence("weather", heavy)
      const bytes = bounded.claims.reduce((sum, entry) => sum + Buffer.byteLength(entry.body, "utf8"), 0)
      expect(bytes).toBeLessThanOrEqual(CommunityAnswer.MAX_EVIDENCE_BYTES)
    }),
  )

  it.effect("⚠️ irrelevant history is not evidence, and a question of stopwords selects nothing", () =>
    Effect.gen(function* () {
      const history = [claim({ body: "the cat sat on the mat" }), claim({ body: "a bridge collapsed downtown" })]
      const picked = CommunityAnswer.selectEvidence("what happened to the bridge", history)
      expect(picked.claims.map((entry) => entry.body)).toEqual(["a bridge collapsed downtown"])

      expect(CommunityAnswer.selectEvidence("what is it", history)).toEqual({ claims: [], withheld: 0 })
    }),
  )
})

describe("a refusal and a delivery are CLAIMS that must be proven (Codex P1)", () => {
  it.effect("🔴 a refusal is bound to the refuser, the asker, and the question", () =>
    Effect.gen(function* () {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519")
      const raw = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(12)
      const author = `nid_${raw.toString("base64url")}`
      const asker = mintIdentity().networkID
      const request = "the-ask-signature"

      const unsigned = { author, asker, request, reason: "budget-spent", at: Date.now() }
      const refusal = {
        ...unsigned,
        signature: nodeSign(null, Buffer.from(CommunityAnswer.refusalBytes(unsigned)), privateKey).toString(
          "base64url",
        ),
      }
      expect(CommunityAnswer.verifyRefusal(refusal, { author, asker, request })).toBe(true)

      expect(CommunityAnswer.verifyRefusal(refusal, { author, asker, request: "another-question" })).toBe(false)
      expect(CommunityAnswer.verifyRefusal(refusal, { author, asker: mintIdentity().networkID, request })).toBe(false)
      expect(
        CommunityAnswer.verifyRefusal({ ...refusal, author: mintIdentity().networkID }, { author, asker, request }),
      ).toBe(false)
      expect(CommunityAnswer.verifyRefusal({ ...refusal, reason: "whatever" }, { author, asker, request })).toBe(false)
    }),
  )

  it.effect("🔴 a delivery ack proves possession without disclosing the verdict", () =>
    Effect.gen(function* () {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519")
      const raw = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(12)
      const recipient = `nid_${raw.toString("base64url")}`
      const sender = mintIdentity().networkID
      const message = "sha256-of-the-envelope"

      const unsigned = { recipient, sender, message, at: Date.now() }
      const ack = {
        ...unsigned,
        signature: nodeSign(null, Buffer.from(CommunityDirect.deliveryBytes(unsigned)), privateKey).toString(
          "base64url",
        ),
      }
      expect(CommunityDirect.verifyDelivery(ack, { recipient, sender, message })).toBe(true)

      const impostor = mintIdentity().networkID
      expect(
        CommunityDirect.verifyDelivery({ ...ack, recipient: impostor }, { recipient: impostor, sender, message }),
      ).toBe(false)
      expect(CommunityDirect.verifyDelivery(ack, { recipient, sender, message: "a-different-message" })).toBe(false)
      expect(Object.keys(ack).sort()).toEqual(["at", "message", "recipient", "sender", "signature"])
    }),
  )
})
