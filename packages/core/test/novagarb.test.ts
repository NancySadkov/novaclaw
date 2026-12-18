import { projectFolders } from "./lib/access"
import fs from "fs/promises"
import path from "path"
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Access } from "@novaclaw/core/access"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { makeGlobalNode } from "@novaclaw/core/effect/app-node"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Location } from "@novaclaw/core/location"
import { LocationMutation } from "@novaclaw/core/location-mutation"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { Database } from "../src/database/database"
import { EventV2 } from "../src/event"
import { Offline } from "../src/offline"
import { SettingsConfigStore } from "../src/settings-config-store"
import { NovaGarbClient } from "../src/novagarb/client"
import { NovaGarb } from "../src/novagarb/service"
import { MediaCreateTool } from "../src/tool/media-create"
import { MediaListenTool } from "../src/tool/media-listen"
import { MediaShared } from "../src/tool/media-shared"
import { MediaTrainTool } from "../src/tool/media-train"
import { location } from "./fixture/location"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { executeTool, toolIdentity } from "./lib/tool"

const ready = { ready: true }
const fullCapabilities = (): Record<NovaGarbClient.Kind, NovaGarbClient.Capability> => ({
  image: { ready: true, models: [{ id: "qwen-turbo", name: "Qwen" }], defaultModel: "qwen-turbo", loras: [{ id: "nova", name: "Nova", note: "the eye", trigger: "nova eye" }] },
  edit: ready,
  emotions: ready,
  video: ready,
  music: ready,
  cover: ready,
  sound: ready,
  speak: { ready: false, reason: "The audio node is not running.", voices: [] },
  transcribe: ready,
  describe: { ready: false, reason: "The audio node is not running." },
  "train-image": ready,
  "train-music": ready,
  "train-voice": { ready: false, reason: "The audio node is not running." },
  classify: { ready: true, models: [{ id: "laya", name: "Laya" }], defaultModel: "laya" },
})

interface FakeJob extends Omit<NovaGarbClient.Job, "status" | "files" | "error" | "text"> {
  status: NovaGarbClient.JobStatus
  files: NovaGarbClient.ResultFile[]
  error?: string
  text?: string
  request: Record<string, unknown>
}

const makeFake = () => {
  const state = {
    down: false,
    protocol: NovaGarbClient.PROTOCOL,
    capabilities: fullCapabilities(),
    calls: [] as string[],
    jobs: new Map<number, FakeJob>(),
    uploads: [] as string[],
    nextID: 0,
    settle: (job: FakeJob) => {
      job.status = "done"
    },
  }
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
  const fetchImpl: NovaGarbClient.FetchLike = async (url, init) => {
    const parsed = new URL(url)
    const route = parsed.pathname.replace("/novagarb/v1", "")
    state.calls.push(`${init?.method ?? "GET"} ${route}`)
    if (state.down) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } })
    if (route === "/info") return json({ name: "novagarb", protocol: state.protocol, version: "0.1.0" })
    if ((init?.headers as Record<string, string> | undefined)?.Authorization !== "Bearer secret")
      return json({ error: "missing or wrong token" }, 401)
    if (route === "/capabilities") return json({ protocol: state.protocol, version: "0.1.0", capabilities: state.capabilities })
    if (route === "/uploads") {
      state.uploads.push(parsed.searchParams.get("name") ?? "")
      return json({ path: `/novagarb/uploads/${parsed.searchParams.get("name")}` }, 201)
    }
    if (route === "/jobs" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { jobs: { kind: NovaGarbClient.Kind; request: Record<string, unknown> }[] }
      const bad = body.jobs.findIndex((job) => job.kind === "image" && !job.request["prompt"])
      if (bad >= 0) return json({ error: `job ${bad + 1}: "prompt" is required` }, 400)
      const made = body.jobs.map((job) => {
        const record: FakeJob = { id: ++state.nextID, kind: job.kind, title: `${job.kind} job`, status: "queued", files: [], request: job.request }
        state.jobs.set(record.id, record)
        return record
      })
      return json({ jobs: made }, 201)
    }
    const match = /^\/jobs\/(\d+)(\/files\/(\d+))?$/.exec(route)
    if (match) {
      const job = state.jobs.get(Number(match[1]))
      if (!job) return json({ error: `there is no job ${match[1]}` }, 404)
      if (match[3] !== undefined) return new Response(await fs.readFile(job.files[Number(match[3])]!.path))
      if (job.status === "queued") state.settle(job)
      return json({ job, seen: job.status })
    }
    return json({ error: "no such call" }, 404)
  }
  return { state, fetchImpl }
}

const sessionID = SessionV2.ID.make("ses_novagarb_tool_test")
const checks: Access.Request[] = []
let refuse = false
const permission = Layer.succeed(
  Access.Service,
  Access.Service.of({
    folders: () => projectFolders(),
    check: (request) =>
      Effect.sync(() => {
        checks.push(request)
      }).pipe(
        Effect.andThen(
          refuse
            ? Effect.fail(new Access.DeniedError({ need: request.need, subjects: request.subjects, reason: "outside-folders", folders: ["/project"] }))
            : Effect.void,
        ),
      ),
    fullAccess: () => Effect.succeed(false),
  }),
)

const rig = (options: { advert?: boolean; url?: string } = {}) => {
  const fake = makeFake()
  const clock = { now: 1_000_000 }
  const advert = { present: options.advert ?? true, pid: 1 }
  const node = makeGlobalNode({
    service: NovaGarb.Service,
    layer: NovaGarb.layerWith({
      fetch: fake.fetchImpl,
      now: () => clock.now,
      advert: () => (advert.present ? { protocol: NovaGarbClient.PROTOCOL, url: options.url ?? "http://127.0.0.1:7862", token: "secret", pid: advert.pid, version: "0.1.0" } : undefined),
    }),
    deps: [SettingsConfigStore.node, EventV2.node, Offline.node],
  })
  return { fake, clock, advert, node }
}

const withService = <A, E>(
  setup: ReturnType<typeof rig>,
  body: (novaGarb: NovaGarb.Interface, store: SettingsConfigStore.Interface) => Effect.Effect<A, E, never>,
) =>
  Effect.gen(function* () {
    return yield* body(yield* NovaGarb.Service, yield* SettingsConfigStore.Service)
  }).pipe(
    Effect.provide(
      AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node, SettingsConfigStore.node, NovaGarb.node]), [[NovaGarb.node, setup.node]]),
    ),
  )

const withTools = <A, E>(
  setup: ReturnType<typeof rig>,
  directory: string,
  body: (registry: ToolRegistry.Interface, store: SettingsConfigStore.Interface) => Effect.Effect<A, E, never>,
) =>
  Effect.gen(function* () {
    return yield* body(yield* ToolRegistry.Service, yield* SettingsConfigStore.Service)
  }).pipe(
    Effect.provide(
      AppNodeBuilder.build(
        LayerNode.group([
          Database.node,
          SettingsConfigStore.node,
          ToolRegistry.node,
          ToolRegistry.toolsNode,
          LocationMutation.node,
          MediaCreateTool.node,
          MediaListenTool.node,
          MediaTrainTool.node,
        ]),
        [
          [NovaGarb.node, setup.node],
          [Location.node, Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(directory) })))],
          [Access.node, permission],
          [ToolOutputStore.node, ToolOutputStore.nodeWithoutConfig],
        ],
      ),
    ),
  )

const horizon = (registry: ToolRegistry.Interface) =>
  registry
    .materialize()
    .pipe(
      Effect.map((materialized) =>
        [...materialized.definitions.map(({ name }) => name), ...materialized.deferred.map((source) => source.definition.name)].filter((name) =>
          name.startsWith("media_"),
        ),
      ),
    )

const invoke = (registry: ToolRegistry.Interface, name: string, input: Record<string, unknown>, id = `call-${name}`) =>
  executeTool(registry, { sessionID, ...toolIdentity, call: { type: "tool-call", id, name, input } }).pipe(
    Effect.map((result) => ({ type: result.type, text: JSON.stringify(result) })),
  )

const it = testEffect(Layer.empty)

describe("the NovaGarb connection", () => {
  it.live("is off until the user turns it on, and then finds this computer's NovaGarb with nothing typed", () => {
    const setup = rig()
    return withService(setup, (novaGarb, store) =>
      Effect.gen(function* () {
        const off = yield* novaGarb.status()
        expect(off.state).toBe("off")
        expect(off.reason).toBe(NovaGarb.OFF_REASON)
        expect(yield* novaGarb.ready(["image"])).toBe(false)
        expect(yield* novaGarb.whyNotReady(["image"])).toBe(NovaGarb.OFF_REASON)
        expect(setup.fake.state.calls).toEqual([])

        yield* store.set("novagarb", { enabled: true })
        const on = yield* novaGarb.status()
        expect(on.state).toBe("connected")
        expect(on.url).toBe("http://127.0.0.1:7862")
        expect(on.sameComputer).toBe(true)
        expect(yield* novaGarb.ready(["image"])).toBe(true)
        expect(yield* novaGarb.ready(["speak", "describe"])).toBe(false)
        expect(yield* novaGarb.whyNotReady(["speak", "describe"])).toBe("The audio node is not running.")
        expect(yield* novaGarb.ready(["speak", "transcribe"])).toBe(true)

        yield* store.set("novagarb", { enabled: false })
        expect((yield* novaGarb.status()).state).toBe("off")
        expect(yield* novaGarb.connect().pipe(Effect.flip)).toMatchObject({ reason: NovaGarb.OFF_REASON })
      }),
    )
  })

  it.live("says in words why it is not connected: nothing running, a wrong token, another protocol", () => {
    const setup = rig({ advert: false })
    return withService(setup, (novaGarb, store) =>
      Effect.gen(function* () {
        yield* store.set("novagarb", { enabled: true })
        expect(yield* novaGarb.status()).toMatchObject({ state: "unavailable", reason: NovaGarb.NOT_RUNNING_REASON })
        expect(yield* novaGarb.whyNotReady(["image"])).toBe(NovaGarb.NOT_RUNNING_REASON)

        yield* store.set("novagarb", { enabled: true, url: "http://192.168.1.20:7862/", token: "wrong" })
        const refused = yield* novaGarb.status()
        expect(refused.state).toBe("unavailable")
        expect(refused.url).toBe("http://192.168.1.20:7862")
        expect(refused.reason).toContain("refused the password")

        setup.fake.state.protocol = "novagarb/9"
        yield* store.set("novagarb", { enabled: true, url: "http://192.168.1.20:7862", token: "secret" })
        expect((yield* novaGarb.status()).reason).toContain("novagarb/1 is needed")

        setup.fake.state.protocol = NovaGarbClient.PROTOCOL
        const connected = yield* novaGarb.status({ fresh: true })
        expect(connected).toMatchObject({ state: "connected", sameComputer: false })
      }),
    )
  })

  it.live("retries a NovaGarb that went away with doubling waits, and reconnects when it is back", () => {
    const setup = rig()
    return withService(setup, (novaGarb, store) =>
      Effect.gen(function* () {
        yield* store.set("novagarb", { enabled: true })
        expect((yield* novaGarb.status()).state).toBe("connected")
        const probes = () => setup.fake.state.calls.filter((call) => call === "GET /info").length

        setup.fake.state.down = true
        setup.clock.now += NovaGarb.CONNECTED_TTL_MS + 1
        expect((yield* novaGarb.status()).state).toBe("unavailable")
        const afterFirstFailure = probes()

        const waits = [5_000, 10_000, 20_000, 40_000]
        for (const wait of waits) {
          setup.clock.now += wait - 1
          yield* novaGarb.status()
          expect(probes()).toBe(afterFirstFailure + waits.indexOf(wait))
          setup.clock.now += 1
          yield* novaGarb.status()
          expect(probes()).toBe(afterFirstFailure + waits.indexOf(wait) + 1)
        }
        expect(NovaGarb.retryDelayMs(30)).toBe(NovaGarb.RETRY_MAX_MS)
        expect((yield* novaGarb.status()).reason).toBe(NovaGarb.STOPPED_REASON)

        const beforeRestart = probes()
        setup.fake.state.down = false
        yield* novaGarb.status()
        expect(probes()).toBe(beforeRestart)
        setup.advert.pid = 2
        expect((yield* novaGarb.status()).state).toBe("connected")
        setup.fake.state.down = true
        setup.clock.now += NovaGarb.CONNECTED_TTL_MS + 1
        yield* novaGarb.status()

        setup.fake.state.down = false
        setup.clock.now += NovaGarb.RETRY_MAX_MS
        expect((yield* novaGarb.status()).state).toBe("connected")
        setup.fake.state.down = true
        setup.clock.now += NovaGarb.CONNECTED_TTL_MS + 1
        yield* novaGarb.status()
        const again = probes()
        setup.clock.now += NovaGarb.RETRY_BASE_MS
        yield* novaGarb.status()
        expect(probes()).toBe(again + 1)
      }),
    )
  })
})

describe("the media tools", () => {
  it.live("are offered only while NovaGarb is connected, and are withdrawn when it goes away", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() => tmpdir()),
          (held) => Effect.promise(() => held[Symbol.asyncDispose]()),
        )
        const setup = rig()
        yield* withTools(setup, dir.path, (registry, store) =>
          Effect.gen(function* () {
            expect(yield* horizon(registry)).toEqual([])

            yield* store.set("novagarb", { enabled: true })
            expect((yield* horizon(registry)).sort()).toEqual(["media_create", "media_listen", "media_train"])

            setup.fake.state.capabilities = { ...fullCapabilities(), transcribe: { ready: false, reason: "The audio node is not running." } }
            setup.clock.now += NovaGarb.CONNECTED_TTL_MS + 1
            yield* horizon(registry)
            yield* Effect.sleep("100 millis")
            expect((yield* horizon(registry)).sort()).toEqual(["media_create", "media_train"])

            setup.fake.state.down = true
            setup.clock.now += NovaGarb.CONNECTED_TTL_MS + 1
            yield* horizon(registry)
            yield* Effect.sleep("100 millis")
            expect(yield* horizon(registry)).toEqual([])
          }),
        )
      }),
    ),
  )

  it.live("media_create lists what is available, makes a batch, and saves the results into the working folder", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() => tmpdir()),
          (held) => Effect.promise(() => held[Symbol.asyncDispose]()),
        )
        const made = path.join(dir.path, "novagarb-out.png")
        yield* Effect.promise(() => fs.writeFile(made, "PNGDATA"))
        const setup = rig()
        setup.fake.state.settle = (job) => {
          if (job.kind === "sound") {
            job.status = "failed"
            job.error = "Not enough memory on the server for LTX-2.5 sound."
            return
          }
          job.status = "done"
          job.files = [
            { index: 0, name: "novagarb-out.png", type: "image", mime: "image/png", size: 7, path: made },
            { index: 1, name: "novagarb-out.json", type: "other", mime: "application/json", size: 2, path: made },
          ]
        }
        checks.length = 0
        refuse = false
        yield* withTools(setup, dir.path, (registry, store) =>
          Effect.gen(function* () {
            yield* store.set("novagarb", { enabled: true })

            const listed = yield* invoke(registry, "media_create", {})
            expect(listed.text).toContain("image: available; trained LoRAs nova (the eye).")
            expect(listed.text, "the agent is not offered models to name: NovaGarb uses its user's pick").not.toContain("qwen-turbo")
            expect(listed.text).toContain("speak: not available. The audio node is not running.")

            const result = yield* invoke(registry, "media_create", {
              items: [
                { kind: "image", prompt: "a gold eye", loras: ["nova"], count: 2 },
                { kind: "sound", prompt: "a door slams" },
              ],
            })
            expect(result.text).toContain("image job (job 1): done.")
            expect(result.text).toContain(`saved image: ${dir.path.split(path.sep).join("/")}/media/image-1-novagarb-out.png`)
            expect(result.text).not.toContain("novagarb-out.json")
            expect(result.text).toContain("sound job (job 2): failed. Not enough memory on the server for LTX-2.5 sound.")
            expect(yield* Effect.promise(() => fs.readFile(path.join(dir.path, "media", "image-1-novagarb-out.png"), "utf8"))).toBe("PNGDATA")
            expect(setup.fake.state.jobs.get(1)!.request).toMatchObject({ prompt: "a gold eye", loras: ["nova"], count: 2 })
            expect(checks.some((check) => check.need === "write" && check.subjects[0]!.endsWith("image-1-novagarb-out.png"))).toBe(true)

            const refused = yield* invoke(registry, "media_create", { items: [{ kind: "image", prompt: "" }] })
            expect(refused.type).toBe("error")
            expect(refused.text).toContain('job 1: \\"prompt\\" is required')

            const missing = yield* invoke(registry, "media_create", { items: [{ kind: "edit", prompt: "make it night", image: "nothing.png" }] })
            expect(missing.type).toBe("error")
            expect(missing.text).toContain("The picture was not found: nothing.png")

            yield* Effect.promise(() => fs.writeFile(path.join(dir.path, "theme.wav"), "RIFF"))
            const covered = yield* invoke(registry, "media_create", {
              items: [{ kind: "cover", prompt: "slow piano lullaby", audio: "theme.wav", tempo: 60, count: 2 }],
            })
            expect(covered.type).not.toBe("error")
            const coverJob = [...setup.fake.state.jobs.values()].find((job) => job.kind === "cover")!
            expect(coverJob.request).toMatchObject({ style: "slow piano lullaby", tempo: 60, count: 2 })
            expect(String(coverJob.request["audio"])).toMatch(/theme\.wav$/)
            expect(checks.some((check) => check.need === "read" && check.subjects[0]!.endsWith("theme.wav"))).toBe(true)
            const noTheme = yield* invoke(registry, "media_create", { items: [{ kind: "cover", prompt: "jazz" }] })
            expect(noTheme.type).toBe("error")
            expect(noTheme.text).toContain("a cover needs `audio`")

            refuse = true
            const denied = yield* invoke(registry, "media_create", { items: [{ kind: "edit", prompt: "make it night", image: "novagarb-out.png" }] })
            expect(denied.type).toBe("error")
            expect(denied.text).toContain("Not allowed")
            refuse = false
          }),
        )
      }),
    ),
  )

  it.live("media_listen returns the words NovaGarb heard, and names the reason when listening is not possible", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() => tmpdir()),
          (held) => Effect.promise(() => held[Symbol.asyncDispose]()),
        )
        yield* Effect.promise(() => fs.writeFile(path.join(dir.path, "memo.wav"), "RIFF"))
        const setup = rig({ url: "http://192.168.1.20:7862" })
        setup.fake.state.settle = (job) => {
          job.status = "done"
          job.text = "good morning nova"
        }
        refuse = false
        yield* withTools(setup, dir.path, (registry, store) =>
          Effect.gen(function* () {
            yield* store.set("novagarb", { enabled: true })
            const heard = yield* invoke(registry, "media_listen", { audio: "memo.wav", mode: "transcribe", language: "en" })
            expect(heard.text).toContain("good morning nova")
            expect(setup.fake.state.uploads).toEqual(["memo.wav"])
            expect(setup.fake.state.jobs.get(1)!.request).toMatchObject({ audio: "/novagarb/uploads/memo.wav", language: "en" })

            const described = yield* invoke(registry, "media_listen", { audio: "memo.wav" })
            expect(described.type).toBe("error")
            expect(described.text).toContain("NovaGarb cannot describe right now. The audio node is not running.")
          }),
        )
      }),
    ),
  )

  it.live("a job that outlasts the call is reported with its number instead of being waited for", () =>
    Effect.gen(function* () {
      const fake = makeFake()
      fake.state.settle = () => {}
      const client = NovaGarbClient.make({ url: "http://127.0.0.1:7862", token: "secret" }, fake.fetchImpl)
      const connection: NovaGarb.Connection = { client, status: { state: "connected", sameComputer: true, checkedAt: 0 } }
      const [started] = yield* Effect.promise(() => client.submit([{ kind: "music", request: { style: "slow blues" } }], "test"))
      const [pending] = yield* MediaShared.waitFor(connection, [started!.id], Date.now() + 300)
      expect(pending!.status).toBe("queued")
      expect(MediaShared.jobLines(pending!, []).join("\n")).toContain("Ask again later with jobs: [1] to collect it; do not start it a second time.")
    }),
  )
})
