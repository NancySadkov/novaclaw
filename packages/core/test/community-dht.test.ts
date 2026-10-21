import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Fiber, Layer } from "effect"
import { CommunityDht } from "@novaclaw/core/community/dht"
import { absent, peers, scripted } from "./fixture/dht-sidecar"


const run = <A>(effect: Effect.Effect<A, never, CommunityDht.Service>, options: CommunityDht.Options) =>
  Effect.runPromise(Effect.provide(effect, CommunityDht.layerWith(options)) as Effect.Effect<A>)

describe("CommunityDht.parse", () => {
  test("🔴 addresses that could not be dialled are dropped, not passed on", () => {
    expect(CommunityDht.parse(JSON.stringify({ peers: ["1.2.3.4:4096", "not-an-address", "", 42] }))).toEqual([
      "1.2.3.4:4096",
    ])
    expect(CommunityDht.parse(JSON.stringify({ peers: ["evil.example:4096/../etc"] }))).toEqual([])
  })

  test("⚠️ malformed output is NO PEERS, never a throw", () => {
    expect(CommunityDht.parse("not json at all")).toEqual([])
    expect(CommunityDht.parse("")).toEqual([])
    expect(CommunityDht.parse(JSON.stringify({ peers: "1.2.3.4:4096" }))).toEqual([])
    expect(CommunityDht.parse(JSON.stringify({ announced: true }))).toEqual([])
  })

  test("bounded, and duplicates collapse", () => {
    const many = Array.from({ length: 40 }, (_, index) => `10.0.0.${index}:4096`)
    expect(CommunityDht.parse(JSON.stringify({ peers: many })).length).toBe(CommunityDht.MAX_DHT_PEERS)
    expect(CommunityDht.parse(JSON.stringify({ peers: ["1.2.3.4:1", "1.2.3.4:1"] }))).toEqual(["1.2.3.4:1"])
  })
})

describe("reading the sidecar's output", () => {
  test("🔴 an unterminated flood is REFUSED rather than accumulated", () => {
    const state = { buffer: "" }
    expect(CommunityDht.readLines(state, "x".repeat(1024))).toEqual([])
    expect(CommunityDht.readLines(state, "x".repeat(CommunityDht.MAX_REPLY_BYTES))).toBeUndefined()
  })

  test("⚠️ a long BURST of complete lines is not an overrun", () => {
    const state = { buffer: "" }
    const NEWLINE = String.fromCharCode(10)
    const many =
      Array.from({ length: 8_000 }, (_, index) => `{"line":${index},"pad":"xxxxxxxxxx"}`).join(NEWLINE) + NEWLINE
    expect(many.length).toBeGreaterThan(CommunityDht.MAX_REPLY_BYTES)
    const lines = CommunityDht.readLines(state, many)
    expect(lines?.length).toBe(8_000)
    expect(state.buffer, "nothing unterminated is left holding memory").toBe("")
  })

  test("lines split across chunks are reassembled", () => {
    const state = { buffer: "" }
    expect(CommunityDht.readLines(state, '{"peers":')).toEqual([])
    expect(CommunityDht.readLines(state, '["1.2.3.4:1"]}' + String.fromCharCode(10))).toEqual([
      '{"peers":["1.2.3.4:1"]}',
    ])
  })
})

describe("CommunityDht.find", () => {
  test("🔴 a MISSING sidecar answers no peers — the ordinary case on most machines", async () => {
    const found = await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        return yield* dht.find()
      }),
      { start: absent },
    )
    expect(found).toEqual([])
  })

  test("🔴 a HANGING sidecar does not hold discovery open, and is not kept", async () => {
    const sidecar = scripted([undefined])
    const started = Date.now()
    const found = await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        return yield* dht.find()
      }),
      { start: sidecar.start, timeoutMs: 500 },
    )
    expect(found).toEqual([])
    expect(Date.now() - started).toBeLessThan(4_000)
    expect(sidecar.state.stopped, "a wedged sidecar must be stopped, not kept for the next lookup").toBe(1)
  })

  test("peers the sidecar reports come back in the shape learnFrom consumes", async () => {
    const sidecar = scripted([peers(["203.0.113.9:4096", "peer.example:8443"])])
    const found = await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        return yield* dht.find()
      }),
      { start: sidecar.start },
    )
    expect(found).toEqual(["203.0.113.9:4096", "peer.example:8443"])
  })

  test("🔴 the sidecar is started ONCE and reused across lookups", async () => {
    const sidecar = scripted([peers(["1.1.1.1:4096"]), peers(["2.2.2.2:4096"])])
    const found = await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        const first = yield* dht.find()
        const second = yield* dht.find()
        return [first, second]
      }),
      { start: sidecar.start },
    )
    expect(found).toEqual([["1.1.1.1:4096"], ["2.2.2.2:4096"]])
    expect(sidecar.state.starts, "the sidecar must be started once, not once per lookup").toBe(1)
  })

  test("🔴 nothing is started until the first lookup", async () => {
    const sidecar = scripted([peers([])])
    await Effect.runPromise(
      Effect.provide(Effect.void, CommunityDht.layerWith({ start: sidecar.start })) as Effect.Effect<void>,
    )
    expect(sidecar.state.starts, "building the layer must not spawn a DHT node").toBe(0)
  })

  test("🔴 announcing happens ONCE per living sidecar, not once per lookup", async () => {
    const sidecar = scripted([JSON.stringify({ announced: true }), peers(["1.1.1.1:4096"]), peers(["1.1.1.1:4096"])])
    await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        yield* dht.find({ announce: "203.0.113.9:4096" })
        yield* dht.find({ announce: "203.0.113.9:4096" })
      }),
      { start: sidecar.start },
    )
    const announces = sidecar.state.written.filter((line) => line.includes("announce"))
    expect(announces.length, "the same address must not be announced twice").toBe(1)
    expect(sidecar.state.written.filter((line) => line.includes('"find"')).length).toBe(2)
  })

  test("🔴 a MALFORMED announce address is never published, and does not cost the lookup", async () => {
    const sidecar = scripted([peers(["1.1.1.1:4096"])])
    const found = await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        return yield* dht.find({ announce: "not an address" })
      }),
      { start: sidecar.start },
    )
    expect(found).toEqual(["1.1.1.1:4096"])
    expect(sidecar.state.written, "junk must not reach the commons").toEqual(['{"op":"find"}'])
  })

  test("⚠️ what counts as announceable", () => {
    expect(CommunityDht.isAnnounceable("203.0.113.9:4096")).toBe(true)
    expect(CommunityDht.isAnnounceable("nova.example.com:443")).toBe(true)
    expect(CommunityDht.isAnnounceable(" 203.0.113.9:4096 "), "a pasted address carries whitespace").toBe(true)
    expect(CommunityDht.isAnnounceable("203.0.113.9")).toBe(false)
    expect(CommunityDht.isAnnounceable("https://nova.example.com:443")).toBe(false)
    expect(CommunityDht.isAnnounceable("")).toBe(false)
  })

  test("⚠️ without an announce, nothing is advertised", async () => {
    const sidecar = scripted([peers([])])
    await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        return yield* dht.find()
      }),
      { start: sidecar.start },
    )
    expect(sidecar.state.written).toEqual(['{"op":"find"}'])
  })

  test("🔴 a sidecar that DIES is replaced on the next lookup, and re-announces", async () => {
    const sidecar = scripted([
      JSON.stringify({ announced: true }),
      peers(["1.1.1.1:4096"]),
      JSON.stringify({ announced: true }),
      peers(["2.2.2.2:4096"]),
    ])
    const found = await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        const first = yield* dht.find({ announce: "203.0.113.9:4096" })
        yield* Effect.sync(() => sidecar.state.kill?.())
        const second = yield* dht.find({ announce: "203.0.113.9:4096" })
        return [first, second]
      }),
      { start: sidecar.start },
    )
    expect(found).toEqual([["1.1.1.1:4096"], ["2.2.2.2:4096"]])
    expect(sidecar.state.starts, "a dead sidecar must be replaced").toBe(2)
    const announces = sidecar.state.written.filter((line) => line.includes("announce"))
    expect(announces.length, "a REPLACED sidecar knows nothing — it must be told again").toBe(2)
  })

  test("🔴 two lookups at once do not read each other's replies", async () => {
    const sidecar = scripted([peers(["1.1.1.1:4096"]), peers(["2.2.2.2:4096"])])
    const found = await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        return yield* Effect.all([dht.find(), dht.find()], { concurrency: 2 })
      }),
      { start: sidecar.start },
    )
    expect(found.map((list) => [...list]).sort()).toEqual([["1.1.1.1:4096"], ["2.2.2.2:4096"]])
    expect(sidecar.state.starts).toBe(1)
  })

  test("🔴 closing the scope stops the sidecar", async () => {
    const sidecar = scripted([peers([])])
    await Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const dht = yield* CommunityDht.Service
          yield* dht.find()
        }),
        CommunityDht.layerWith({ start: sidecar.start }),
      ) as Effect.Effect<void>,
    )
    expect(sidecar.state.stopped, "the sidecar must not outlive the layer that started it").toBe(1)
  })
})

describe("an announcement is only claimed when it happened", () => {
  test("🔴 `announced: false` is NOT recorded as published, and is retried", async () => {
    const sidecar = scripted([
      JSON.stringify({ announced: false }),
      peers([]),
      JSON.stringify({ announced: true }),
      peers([]),
    ])
    const state = await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        yield* dht.find({ announce: "203.0.113.9:4096" })
        const failed = yield* dht.announced()
        yield* dht.find({ announce: "203.0.113.9:4096" })
        return { failed, then: yield* dht.announced() }
      }),
      { start: sidecar.start },
    )

    expect(state.failed?.published, "a refused announcement must not read as published").toBe(false)
    expect(state.then?.published, "and the next discovery must try again").toBe(true)
    const announces = sidecar.state.written.filter((line) => line.includes("announce"))
    expect(announces.length, "twice: the first failed, so it was not remembered").toBe(2)
  })

  test("⚠️ a CONFIRMED announcement is not repeated", () => {
    expect(CommunityDht.announcedOk(JSON.stringify({ announced: true }))).toBe(true)
    expect(CommunityDht.announcedOk(JSON.stringify({ announced: false }))).toBe(false)
    expect(CommunityDht.announcedOk("not json")).toBe(false)
    expect(CommunityDht.announcedOk(JSON.stringify({ peers: [] }))).toBe(false)
  })
})

describe("the layer", () => {
  test("⚠️ the default layer exists and needs nothing", () => {
    expect(Layer.isLayer(CommunityDht.layer)).toBe(true)
  })
})

describe("the sidecar obeys the gate", () => {
  test("🔴 switching the community OFF withdraws and stops a living node", async () => {
    const sidecar = scripted([peers(["1.2.3.4:4096"]), JSON.stringify({ announced: false })])
    await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        yield* dht.find()
        expect(sidecar.state.starts).toBe(1)

        yield* CommunityDht.reconcile({ participates: false })
        expect(sidecar.state.stopped, "a node nobody authorised must not keep republishing").toBe(1)
        expect(sidecar.state.written.at(-1)).toBe(JSON.stringify({ op: "withdraw" }))
      }),
      { start: sidecar.start, timeoutMs: 200 },
    )
  })

  test("⚠️ and the control: a gate that is still open leaves the node alone", async () => {
    const sidecar = scripted([peers([]), peers([])])
    await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        yield* dht.find()
        yield* CommunityDht.reconcile({ participates: true })
        expect(sidecar.state.stopped, "a settings write that changed nothing must not cost a respawn").toBe(0)
        yield* dht.find()
        expect(sidecar.state.starts, "the same node answers the next lookup").toBe(1)
      }),
      { start: sidecar.start, timeoutMs: 200 },
    )
  })

  test("🔴 changing the published address stops the node advertising the old one", async () => {
    const sidecar = scripted([JSON.stringify({ announced: true }), peers([]), JSON.stringify({ announced: false })])
    await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        yield* dht.find({ announce: "1.2.3.4:4096" })
        expect(sidecar.state.stopped).toBe(0)

        yield* CommunityDht.reconcile({ participates: true, announce: "5.6.7.8:4096" })
        expect(sidecar.state.stopped).toBe(1)
        expect(sidecar.state.written.at(-1)).toBe(JSON.stringify({ op: "withdraw" }))
      }),
      { start: sidecar.start, timeoutMs: 200 },
    )
  })

  test("🔴 a REPLACED node's late death does not settle the live node's request", async () => {
    const first = scripted([undefined])
    const second = scripted([peers(["9.9.9.9:4096"])])
    let started = 0
    const start = () => {
      started += 1
      return started === 1 ? first.start() : second.start()
    }
    await run(
      Effect.gen(function* () {
        const dht = yield* CommunityDht.Service
        expect(yield* dht.find()).toEqual([])

        const late = first.state.kill
        const found = yield* dht.find().pipe(Effect.forkChild)
        yield* Effect.yieldNow
        yield* Effect.sync(() => late?.())
        expect(yield* Fiber.join(found), "a dead node's goodbye is not the live node's answer").toEqual([
          "9.9.9.9:4096",
        ])
      }),
      { start, timeoutMs: 500 },
    )
  })
})

describe("finding the sidecar binary", () => {
  test("🔴 a packaged desktop's resources are searched", () => {
    const original = (process as { resourcesPath?: string }).resourcesPath
    const exe = process.platform === "win32" ? "novaclaw-dht.exe" : "novaclaw-dht"
    const resources = mkdtempSync(path.join(tmpdir(), "novaclaw-resources-"))
    mkdirSync(path.join(resources, "dht"))
    writeFileSync(path.join(resources, "dht", exe), "")
    try {
      ;(process as { resourcesPath?: string }).resourcesPath = resources
      expect(CommunityDht.binaryPath(), "a packaged app must look under its own resources").toBe(
        path.join(resources, "dht", exe),
      )
    } finally {
      if (original === undefined) delete (process as { resourcesPath?: string }).resourcesPath
      else (process as { resourcesPath?: string }).resourcesPath = original
      rmSync(resources, { recursive: true, force: true })
    }
  })

  test("⚠️ an explicit override still wins, and the dev tree is the fallback", () => {
    const original = process.env["NOVACLAW_DHT_BINARY"]
    try {
      process.env["NOVACLAW_DHT_BINARY"] = "/somewhere/else/novaclaw-dht"
      expect(CommunityDht.binaryPath()).toBe("/somewhere/else/novaclaw-dht")
    } finally {
      if (original === undefined) delete process.env["NOVACLAW_DHT_BINARY"]
      else process.env["NOVACLAW_DHT_BINARY"] = original
    }
    expect(CommunityDht.binaryPath().split(path.sep).join("/")).toContain("/dht/build/")
  })
})

describe("where the DHT starts, and what may be published (Codex P2/P3)", () => {
  test("🔴 a bootstrap override reaches the sidecar, and absent is not empty", () => {
    const seen: Array<ReadonlyArray<string> | undefined> = []
    const sidecar = scripted([peers([])])
    const start = (_binary: string, bootstrap?: ReadonlyArray<string>) => {
      seen.push(bootstrap)
      return sidecar.start()
    }
    return Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const dht = yield* CommunityDht.Service
          yield* dht.find()
          expect(seen).toEqual([[]])
        }),
        CommunityDht.layerWith({ start, timeoutMs: 200 }),
      ) as Effect.Effect<void>,
    )
  })

  test("🔴 an announce address is PARSED, not pattern-matched", () => {
    expect(CommunityDht.isAnnounceable("example.com:99999")).toBe(false)
    expect(CommunityDht.isAnnounceable("[2001:db8::1]:4096")).toBe(true)

    expect(CommunityDht.isAnnounceable("host:0")).toBe(false)
    expect(CommunityDht.isAnnounceable("host:65535")).toBe(true)
    expect(CommunityDht.isAnnounceable("host:65536")).toBe(false)

    expect(CommunityDht.isAnnounceable("novaclaw.app:443")).toBe(true)
    expect(CommunityDht.isAnnounceable("192.168.1.10:4096")).toBe(true)
    expect(CommunityDht.isAnnounceable("")).toBe(false)
    expect(CommunityDht.isAnnounceable(":4096")).toBe(false)
    expect(CommunityDht.isAnnounceable("[notv6]:80")).toBe(false)

    expect(CommunityDht.splitAnnounce("[2001:db8::1]:4096")).toEqual({ host: "2001:db8::1", port: 4096 })
    expect(CommunityDht.splitAnnounce("novaclaw.app:443")).toEqual({ host: "novaclaw.app", port: 443 })
  })
})
