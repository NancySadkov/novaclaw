import { generateKeyPairSync, sign as nodeSign } from "node:crypto"
import { describe, expect, test } from "bun:test"
import { CommunityAnswer } from "@novaclaw/core/community/answer"


type WireAnswer = {
  readonly answer?: string
  readonly refused?: string
  readonly author?: string
  readonly at?: number
  readonly signature?: string
}

const instance = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const raw = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(12)
  return { networkID: `nid_${raw.toString("base64url")}`, privateKey }
}

describe("an answer is verifiable from the wire alone", () => {
  test("🔴 the asker rebuilds the signature from the reply plus their OWN question", () => {
    const answering = instance()
    const asker = instance().networkID
    const question = "did the bridge come down?"
    const unsigned = {
      author: answering.networkID,
      asker,
      question,
      answer: "I did not see it myself; two peers upriver say no.",
      at: 1_700_000_000_000,
    }

    const wire: WireAnswer = {
      answer: unsigned.answer,
      author: unsigned.author,
      at: unsigned.at,
      signature: nodeSign(null, Buffer.from(CommunityAnswer.canonicalBytes(unsigned)), answering.privateKey).toString(
        "base64url",
      ),
    }

    const rebuilt = {
      author: wire.author!,
      asker,
      question,
      answer: wire.answer!,
      at: wire.at!,
      signature: wire.signature!,
    }
    expect(CommunityAnswer.verify(rebuilt)).toBe(true)
  })

  test("🔴 dropping ANY signed field makes it unverifiable — the silent failure this guards", () => {
    const answering = instance()
    const asker = instance().networkID
    const unsigned = {
      author: answering.networkID,
      asker,
      question: "did the bridge come down?",
      answer: "two peers upriver say no.",
      at: 1_700_000_000_000,
    }
    const signature = nodeSign(
      null,
      Buffer.from(CommunityAnswer.canonicalBytes(unsigned)),
      answering.privateKey,
    ).toString("base64url")

    expect(CommunityAnswer.verify({ ...unsigned, signature, author: instance().networkID })).toBe(false)
    expect(CommunityAnswer.verify({ ...unsigned, signature, at: unsigned.at + 1 })).toBe(false)
    expect(CommunityAnswer.verify({ ...unsigned, signature, answer: "" })).toBe(false)
    expect(CommunityAnswer.verify({ ...unsigned, signature: "" })).toBe(false)
  })
})
