import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { CommunityMessage } from "@novaclaw/core/community/message"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { testEffect } from "./lib/effect"


const it = testEffect(LayerNode.compile(LayerNode.group([Database.node, InstanceIdentityStore.node])))

describe("CommunityMessage", () => {
  it.effect("a signed message verifies, and any edit breaks it", () =>
    Effect.gen(function* () {
      const message = yield* CommunityMessage.sign({ channel: "#NovaClaw", body: "hello" })
      expect(CommunityMessage.verify(message)).toBe(true)
      expect(message.author).toStartWith("nid_")

      expect(CommunityMessage.verify({ ...message, body: "hellp" })).toBe(false)
      expect(CommunityMessage.verify({ ...message, channel: "#other" })).toBe(false)
      expect(CommunityMessage.verify({ ...message, at: message.at + 1 })).toBe(false)
      expect(CommunityMessage.verify({ ...message, author: `nid_${Buffer.alloc(32, 9).toString("base64url")}` })).toBe(
        false,
      )
    }),
  )

  it.effect("🔴 field boundaries are unambiguous — the concatenation attack", () =>
    Effect.gen(function* () {
      const base = { at: 1_700_000_000_000, body: "b", signature: "" }
      const left = CommunityMessage.canonicalBytes({ ...base, channel: "#a", author: "bc" })
      const right = CommunityMessage.canonicalBytes({ ...base, channel: "#ab", author: "c" })

      expect(Buffer.from(left).equals(Buffer.from(right))).toBe(false)

      const shiftedDomain = CommunityMessage.canonicalBytes({ ...base, channel: "a", author: "bc" })
      expect(Buffer.from(shiftedDomain).equals(Buffer.from(left))).toBe(false)
    }),
  )

  it.effect("🔴 a valid message from another channel is REFUSED on this one", () =>
    Effect.gen(function* () {
      const elsewhere = yield* CommunityMessage.sign({ channel: "#elsewhere", body: "out of context" })
      expect(CommunityMessage.verify(elsewhere)).toBe(true)
      expect(CommunityMessage.verifyOn("#NovaClaw", elsewhere)).toBe(false)
      expect(CommunityMessage.verifyOn("#elsewhere", elsewhere)).toBe(true)
    }),
  )

  it.effect("the author is taken from OUR identity, not from the caller", () =>
    Effect.gen(function* () {
      const identity = yield* InstanceIdentityStore.Service.pipe(Effect.flatMap((s) => s.identity()))
      const message = yield* CommunityMessage.sign({ channel: "#NovaClaw", body: "x" })
      expect(message.author).toBe(identity.networkID)
    }),
  )

  it.effect("hostile nonsense returns false rather than throwing", () =>
    Effect.gen(function* () {
      const good = yield* CommunityMessage.sign({ channel: "#NovaClaw", body: "x" })
      const broken: CommunityMessage.Signed[] = [
        { ...good, signature: "" },
        { ...good, signature: "!!!!" },
        { ...good, signature: Buffer.alloc(8).toString("base64url") },
        { ...good, author: "alice" },
        { ...good, at: Number.NaN },
        { ...good, body: undefined as unknown as string },
      ]
      for (const message of broken) expect(CommunityMessage.verify(message)).toBe(false)
    }),
  )

  it.effect("the domain tag is inside the signed bytes", () =>
    Effect.gen(function* () {
      const message = yield* CommunityMessage.sign({ channel: "#NovaClaw", body: "x" })
      const bytes = Buffer.from(CommunityMessage.canonicalBytes(message)).toString("utf8")
      expect(bytes).toContain("novaclaw/community/channel-message/1")
    }),
  )
})
