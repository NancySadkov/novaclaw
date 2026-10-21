import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { CommunitySeeds } from "@novaclaw/core/community/seeds"


const run = <A>(effect: Effect.Effect<A>) => Effect.runPromise(effect)

describe("CommunitySeeds.parse", () => {
  test("🔴 TXT chunks are JOINED before anything is read", () => {
    expect(CommunitySeeds.parse([["seed-one.exam", "ple.net:4096"]])).toEqual(["seed-one.example.net:4096"])
  })

  test("several addresses in one record, however the zone editor spaced them", () => {
    expect(CommunitySeeds.parse([["a.example:1, b.example:2  c.example:3"]])).toEqual([
      "a.example:1",
      "b.example:2",
      "c.example:3",
    ])
  })

  test("🔴 bounded, and duplicates collapse", () => {
    const many = Array.from({ length: 50 }, (_, index) => [`host-${index}.example:4096`])
    expect(CommunitySeeds.parse(many).length).toBe(CommunitySeeds.MAX_SEEDS)
    expect(CommunitySeeds.parse([["a.example:1"], ["a.example:1"]])).toEqual(["a.example:1"])
  })

  test("⚠️ junk is dropped rather than dialled", () => {
    expect(CommunitySeeds.parse([["<script>alert(1)</script>"], ["ok.example:1"]])).toEqual(["ok.example:1"])
    expect(CommunitySeeds.parse([[""], ["   "]])).toEqual([])
  })
})

describe("CommunitySeeds.resolve", () => {
  test("🔴 a DNS failure answers NO SEEDS, never an error", async () => {
    const thrown = await run(
      CommunitySeeds.resolve({
        host: "nowhere.invalid",
        lookup: () => Promise.reject(new Error("ENOTFOUND")),
      }),
    )
    expect(thrown).toEqual([])
  })

  test("🔴 a HANGING resolver does not hold the join open", async () => {
    const started = Date.now()
    const answered = await run(CommunitySeeds.resolve({ host: "slow.invalid", lookup: () => new Promise(() => {}) }))
    expect(answered).toEqual([])
    expect(Date.now() - started).toBeLessThan(CommunitySeeds.LOOKUP_TIMEOUT_MS + 2_000)
  })

  test("🔴 turning seeds OFF asks nothing at all", async () => {
    let asked = 0
    const answered = await run(
      CommunitySeeds.resolve({
        settings: { enabled: false },
        lookup: () => {
          asked += 1
          return Promise.resolve([["should-never-be-read.example:1"]])
        },
      }),
    )
    expect(answered).toEqual([])
    expect(asked).toBe(0)
  })

  test("🔴 with NO host configured, nothing is asked at all", async () => {
    let asked = 0
    const answered = await run(
      CommunitySeeds.resolve({
        settings: {},
        lookup: () => {
          asked += 1
          return Promise.resolve([["never-read.example:1"]])
        },
      }),
    )

    expect(asked).toBe(0)
    expect(answered).toEqual([])
  })

  test("a host of your own is used instead of the project's", async () => {
    let sawHost = ""
    await run(
      CommunitySeeds.resolve({
        settings: { host: "my-own-zone.example" },
        lookup: (host) => {
          sawHost = host
          return Promise.resolve([])
        },
      }),
    )
    expect(sawHost).toBe("my-own-zone.example")
    expect(sawHost).not.toBe(CommunitySeeds.DEFAULT_SEED_HOST)
  })

  test("records that resolve become addresses", async () => {
    const found = await run(
      CommunitySeeds.resolve({
        host: "seed.example",
        lookup: () => Promise.resolve([["one.example:4096"], ["two.example:4096"]]),
      }),
    )
    expect(found).toEqual(["one.example:4096", "two.example:4096"])
  })
})
