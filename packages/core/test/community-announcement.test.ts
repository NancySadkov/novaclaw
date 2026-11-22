import { describe, expect, test } from "bun:test"
import { generateKeyPairSync } from "node:crypto"
import { Effect, Layer } from "effect"
import { CommunityAnnouncement } from "@novaclaw/core/community/announcement"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { testEffect } from "./lib/effect"

const projectKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const raw = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(-32)
  return { key: InstanceIdentityStore.networkID(raw), privateKey }
}

const project = projectKey()
const impostor = projectKey()

const post = (title: string, at = Date.now(), signer = project) =>
  CommunityAnnouncement.sign({ key: signer.key, at, title, body: `${title} — details` }, signer.privateKey)

const it = testEffect(
  CommunityAnnouncement.layerWith({ keys: [project.key] }).pipe(
    Layer.provideMerge(LayerNode.compile(LayerNode.group([Database.node]))),
  ),
)

describe("official announcements", () => {
  test("the shipped project key is a real Ed25519 identity", () => {
    expect(CommunityAnnouncement.PROJECT_KEYS.length).toBeGreaterThan(0)
    for (const key of CommunityAnnouncement.PROJECT_KEYS)
      expect(InstanceIdentityStore.parseNetworkID(key)).toBeDefined()
  })

  test("a post signed by the project key verifies", () => {
    expect(CommunityAnnouncement.check(post("Release 0.2"), [project.key])).toBeUndefined()
  })

  test("🔴 a forged post is refused: edited text, a stranger's key, or a stranger signing as the project", () => {
    const genuine = post("Release 0.2")
    expect(CommunityAnnouncement.check({ ...genuine, body: "Download it from evil.example" }, [project.key])).toBe(
      "forged",
    )
    expect(CommunityAnnouncement.check({ ...genuine, title: "Urgent: rotate your key" }, [project.key])).toBe("forged")
    expect(CommunityAnnouncement.check(post("Release 0.2", Date.now(), impostor), [project.key])).toBe("unknown-key")
    const signedByImpostorClaimingProject = CommunityAnnouncement.sign(
      { key: project.key, at: Date.now(), title: "Release 0.2", body: "x" },
      impostor.privateKey,
    )
    expect(CommunityAnnouncement.check(signedByImpostorClaimingProject, [project.key])).toBe("forged")
    expect(CommunityAnnouncement.check({ ...genuine, signature: "" }, [project.key])).toBe("forged")
  })

  test("malformed posts are refused before any signature work", () => {
    expect(CommunityAnnouncement.check(undefined, [project.key])).toBe("malformed")
    expect(CommunityAnnouncement.check({ key: project.key }, [project.key])).toBe("malformed")
    expect(CommunityAnnouncement.check(post("x".repeat(CommunityAnnouncement.MAX_TITLE_BYTES + 1)), [project.key])).toBe(
      "malformed",
    )
    const future = post("from the future", Date.now() + 2 * CommunityAnnouncement.MAX_FUTURE_SKEW_MS)
    expect(CommunityAnnouncement.check(future, [project.key])).toBe("malformed")
  })

  test("the production key list does not trust a test key", () => {
    expect(CommunityAnnouncement.check(post("Release 0.2"))).toBe("unknown-key")
  })

  it.effect("only verified posts are stored, once, newest first", () =>
    Effect.gen(function* () {
      const store = yield* CommunityAnnouncement.Service
      const older = post("older", Date.now() - 60_000)
      const newer = post("newer")

      expect("stored" in (yield* store.receive(older))).toBe(true)
      expect("stored" in (yield* store.receive(newer))).toBe(true)
      expect(yield* store.receive(newer)).toEqual({ rejected: "duplicate" })
      expect(yield* store.receive({ ...newer, body: "tampered" })).toEqual({ rejected: "forged" })
      expect(yield* store.receive(post("stranger", Date.now(), impostor))).toEqual({ rejected: "unknown-key" })

      const held = yield* store.latest()
      expect(held.map((entry) => entry.title)).toEqual(["newer", "older"])
      for (const entry of held) expect(CommunityAnnouncement.check(entry, [project.key])).toBeUndefined()
    }),
  )

  it.effect("the store is bounded: the oldest posts go first", () =>
    Effect.gen(function* () {
      const store = yield* CommunityAnnouncement.Service
      const start = Date.now() - 1_000_000
      for (let index = 0; index < CommunityAnnouncement.MAX_HELD + 5; index++)
        yield* store.receive(post(`post ${index}`, start + index))
      const held = yield* store.latest(CommunityAnnouncement.MAX_HELD)
      expect(held.length).toBe(CommunityAnnouncement.MAX_HELD)
      expect(held.some((entry) => entry.title === "post 0")).toBe(false)
      expect(held[0]?.title).toBe(`post ${CommunityAnnouncement.MAX_HELD + 4}`)
    }),
  )
})
