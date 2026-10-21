import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { Flag } from "@novaclaw/core/flag/flag"
import { CommunityReconcile } from "@novaclaw/core/community/reconcile"
import { CommunityTopic } from "@novaclaw/core/community/topic"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { describe, expect } from "bun:test"
import { Config, Context, Effect, FileSystem, Layer, Path } from "effect"
import { HttpClient, HttpClientRequest, HttpRouter, HttpServer } from "effect/unstable/http"
import * as Socket from "effect/unstable/socket/Socket"
import { WorkspaceV2 } from "@novaclaw/core/workspace"
import { ControlPaths } from "../../src/server/routes/instance/httpapi/groups/control"
import { InstancePaths } from "../../src/server/routes/instance/httpapi/groups/instance"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { HEADER as FenceHeader } from "../../src/server/shared/fence"
import { resetDatabase } from "../fixture/db"
import { tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const testStateLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* Effect.promise(() => resetDatabase())
    yield* Effect.addFinalizer(() => Effect.promise(() => resetDatabase()))
  }),
)

const servedRoutes: Layer.Layer<never, Config.ConfigError, HttpServer.HttpServer> = HttpRouter.serve(
  HttpApiApp.routes,
  { disableListenLog: true, disableLogger: true },
)

const httpApiServerLayer = servedRoutes.pipe(
  Layer.provide(Socket.layerWebSocketConstructorGlobal),
  Layer.provideMerge(NodeHttpServer.layerTest),
  Layer.provideMerge(NodeServices.layer),
)

const it = testEffect(Layer.mergeAll(testStateLayer, httpApiServerLayer))
const handlerContext = Context.empty() as Context.Context<unknown>

const directoryHeader = (dir: string) => HttpClientRequest.setHeader("x-novaclaw-directory", dir)

describe("instance HttpApi", () => {
  it.live("observes optional capabilities without starting them and rejects unknown retries", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const list = yield* HttpClient.get(`/api/capability?directory=${encodeURIComponent(dir)}`)

      expect(list.status).toBe(200)
      expect(yield* list.json).toEqual(
        expect.arrayContaining([
          { name: "local-model", status: { state: "idle" } },
          { name: "messenger-login", status: { state: "idle" } },
          expect.objectContaining({ name: "schedule-scheduler" }),
          expect.objectContaining({ name: "messenger" }),
        ]),
      )

      const accounts = yield* HttpClient.get("/api/messenger/account?agentID=nova")
      expect(accounts.status).toBe(200)
      expect(yield* accounts.json).toEqual([])

      const retry = yield* HttpClientRequest.post(
        `/api/capability/not-declared/retry?directory=${encodeURIComponent(dir)}`,
      ).pipe(HttpClient.execute)
      expect(retry.status).toBe(400)
      expect(yield* retry.json).toMatchObject({ message: "Unknown capability: not-declared" })
    }),
  )

  it.live("lists loaded plugins with what each DECLARED", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const list = yield* HttpClient.get(`/api/plugin?directory=${encodeURIComponent(dir)}`)
      expect(list.status).toBe(200)

      const body = (yield* list.json) as ReadonlyArray<{
        id: string
        source: string
        capabilities?: readonly string[]
      }>
      expect(body.length).toBeGreaterThan(5)

      const byId = new Map(body.map((item) => [item.id, item]))
      expect(byId.get("core/config-reference")?.capabilities?.slice().sort()).toEqual([
        "config",
        "global",
        "location",
        "referenceConfigStore",
      ])
      expect(byId.get("agent")?.capabilities).toEqual(["location"])
      expect(byId.get("variant")?.capabilities).toEqual([])

      expect(body.every((item) => item.source === "internal")).toBe(true)
    }),
  )

  it.live("🔴 health reports the VERIFIABLE identity, not just the claimable one", () =>
    Effect.gen(function* () {
      const response = yield* HttpClient.get("/global/health")
      expect(response.status).toBe(200)
      const body = (yield* response.json) as { instanceID: string; networkID: string }

      expect(body.instanceID).toStartWith("ins_")
      expect(body.networkID).toStartWith("nid_")

      expect(InstanceIdentityStore.parseNetworkID(body.networkID)).toHaveLength(32)

      const raw = JSON.stringify(body)
      expect(raw).not.toContain("secret")
      expect(raw.length).toBeLessThan(500)
    }),
  )

  it.live("serves the launcher pressure summary without the recursive usage payload", () =>
    Effect.gen(function* () {
      const response = yield* HttpClient.get("/api/instance/pressure")
      expect(response.status).toBe(200)
      const body = (yield* response.json) as Record<string, unknown>
      expect(body).toEqual(
        expect.objectContaining({
          measuredAt: expect.any(Number),
          memory: expect.any(Object),
          level: expect.any(String),
          memoryLevel: expect.any(String),
        }),
      )
      expect(body.disk).toBeUndefined()
      expect(body.ram).toBeUndefined()
      expect(body.localModel).toBeUndefined()
    }),
  )

  it.live("🔴 the identity backup carries the secret, and only this endpoint does", () =>
    Effect.gen(function* () {
      const health = (yield* (yield* HttpClient.get("/global/health")).json) as { networkID: string }
      const response = yield* HttpClientRequest.post("/api/identity/backup").pipe(HttpClient.execute)
      expect(response.status).toBe(200)
      const backup = (yield* response.json) as { version: number; networkID: string; secretKey: string }

      expect(backup.networkID).toBe(health.networkID)
      expect(backup.version).toBe(1)

      expect(Buffer.from(backup.secretKey, "base64url")).toHaveLength(32)

      const raw = JSON.stringify(yield* (yield* HttpClient.get("/global/health")).json)
      expect(raw).not.toContain(backup.secretKey)
    }),
  )

  it.live("🔴 restore REFUSES without replace, and never echoes the secret back", () =>
    Effect.gen(function* () {
      const backup = (yield* (yield* HttpClientRequest.post("/api/identity/backup").pipe(HttpClient.execute)).json) as {
        version: number
        id: string
        networkID: string
        secretKey: string
      }

      const refused = yield* HttpClientRequest.post("/api/identity/restore").pipe(
        HttpClientRequest.bodyJson({ backup }),
        Effect.flatMap(HttpClient.execute),
      )
      expect(refused.status).toBe(400)
      expect(JSON.stringify(yield* refused.json)).toContain("confirmed explicitly")

      const accepted = yield* HttpClientRequest.post("/api/identity/restore").pipe(
        HttpClientRequest.bodyJson({ backup, replace: true }),
        Effect.flatMap(HttpClient.execute),
      )
      expect(accepted.status).toBe(200)
      const body = yield* accepted.json

      expect((body as { networkID: string }).networkID).toBe(backup.networkID)

      expect(JSON.stringify(body)).not.toContain(backup.secretKey)
      expect(JSON.stringify(body)).not.toContain("secret")
    }),
  )

  it.live("🔴 the community surface answers — a missing node compiles green and 500s", () =>
    Effect.gen(function* () {
      const empty = yield* HttpClient.get("/api/community/contact")
      expect(empty.status).toBe(200)
      expect(yield* empty.json).toEqual([])

      const bogus = yield* HttpClientRequest.post("/api/community/contact").pipe(
        HttpClientRequest.bodyJson({ networkID: "alice" }),
        Effect.flatMap(HttpClient.execute),
      )
      expect(bogus.status).toBe(400)

      const peer = `nid_${Buffer.alloc(32, 4).toString("base64url")}`
      const added = yield* HttpClientRequest.post("/api/community/contact").pipe(
        HttpClientRequest.bodyJson({ networkID: peer, petname: "spark", routes: ["/ip4/10.0.0.1/udp/1/quic-v1"] }),
        Effect.flatMap(HttpClient.execute),
      )
      expect(added.status).toBe(200)
      expect(yield* added.json).toMatchObject({ networkID: peer, petname: "spark", blocked: false })

      const joined = yield* HttpClientRequest.post("/api/community/channel").pipe(
        HttpClientRequest.bodyJson({ name: "#NovaClaw" }),
        Effect.flatMap(HttpClient.execute),
      )
      expect(joined.status).toBe(200)
      expect(yield* joined.json).toEqual([{ name: "#NovaClaw", muted: false, listed: true }])

      const privateRoom = yield* HttpClientRequest.post("/api/community/channel").pipe(
        HttpClientRequest.bodyJson({ name: "#a-private-room" }),
        Effect.flatMap(HttpClient.execute),
      )
      expect(((yield* privateRoom.json) as { name: string }[]).map((entry) => entry.name)).toContain("#a-private-room")
      const beforeJoining = yield* HttpClient.get("/api/community/listed")
      expect(beforeJoining.status).toBe(503)

      const accepted = yield* HttpClientRequest.patch("/config").pipe(
        HttpClientRequest.bodyJson({ community: { consented: true } }),
        Effect.flatMap(HttpClient.execute),
      )
      expect(accepted.status).toBe(200)

      const advertised = yield* HttpClient.get("/api/community/listed")
      expect(advertised.status).toBe(200)
      expect(yield* advertised.json).toEqual({ channels: ["#NovaClaw"] })

      const history = yield* HttpClient.get(`/api/community/channel/${encodeURIComponent("#NovaClaw")}/history`)
      expect(history.status).toBe(200)
      expect(yield* history.json).toEqual({ messages: [], hidden: 0, held: 0 })

      const transport = yield* HttpClient.get("/api/community/transport")
      expect(transport.status).toBe(200)
      expect(yield* transport.json).toEqual({ kind: "off", reason: "no-peers" })

      const inbound = yield* HttpClientRequest.post("/api/community/inbound").pipe(
        HttpClientRequest.bodyJson({
          topic: "not-a-real-topic",
          message: { channel: "#NovaClaw", author: "nid_forged", at: 1, body: "hi", signature: "AAAA", nonce: 0 },
        }),
        Effect.flatMap(HttpClient.execute),
      )
      expect(inbound.status).toBe(200)
      expect(yield* inbound.json).toEqual({ received: true })

      const afterForgery = yield* HttpClient.get(`/api/community/channel/${encodeURIComponent("#NovaClaw")}/history`)
      expect(yield* afterForgery.json).toEqual({ messages: [], hidden: 0, held: 0 })

      const summaryFor = (topic: string) =>
        HttpClientRequest.post("/api/community/sync/summary").pipe(
          HttpClientRequest.bodyJson({ topic }),
          Effect.flatMap(HttpClient.execute),
          Effect.flatMap((response) => response.json),
        )
      const joinedTopic = yield* summaryFor(CommunityTopic.topicOf("#NovaClaw"))
      const strangerTopic = yield* summaryFor(CommunityTopic.topicOf("#a-room-this-instance-never-joined"))
      expect(joinedTopic).toEqual(strangerTopic)
      expect((joinedTopic as { buckets: string[] }).buckets).toHaveLength(CommunityReconcile.BUCKETS)
    }),
  )

  it.live("serves the OpenAPI document", () =>
    Effect.gen(function* () {
      const response = yield* HttpClient.get("/doc")

      expect(response.status).toBe(200)
      expect(response.headers["content-type"]).toContain("application/json")
      expect(yield* response.json).toMatchObject({
        openapi: expect.any(String),
        info: expect.any(Object),
        paths: expect.objectContaining({
          "/global/health": expect.any(Object),
          "/api/session": expect.any(Object),
        }),
      })
    }),
  )

  it.live("emits a sync fence header for fixed-workspace mutations", () =>
    Effect.gen(function* () {
      const originalWorkspaceID = Flag.NOVACLAW_WORKSPACE_ID
      Flag.NOVACLAW_WORKSPACE_ID = WorkspaceV2.ID.ascending()
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          Flag.NOVACLAW_WORKSPACE_ID = originalWorkspaceID
        }),
      )

      const dir = yield* tmpdirScoped({ git: true })
      const response = yield* HttpClientRequest.post("/api/session").pipe(
        directoryHeader(dir),
        HttpClientRequest.bodyJson({ agent: "build", location: { directory: dir } }),
        Effect.flatMap(HttpClient.execute),
      )

      expect(response.status).toBe(200)
      expect(JSON.parse(response.headers[FenceHeader] ?? "{}")).not.toEqual({})
    }),
  )

  it.live("does not emit sync fence headers for fixed-workspace reads or no-op mutations", () =>
    Effect.gen(function* () {
      const originalWorkspaceID = Flag.NOVACLAW_WORKSPACE_ID
      Flag.NOVACLAW_WORKSPACE_ID = WorkspaceV2.ID.ascending()
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          Flag.NOVACLAW_WORKSPACE_ID = originalWorkspaceID
        }),
      )

      const dir = yield* tmpdirScoped({ git: true })
      const read = yield* HttpClientRequest.get(InstancePaths.path).pipe(directoryHeader(dir), HttpClient.execute)
      const log = yield* HttpClientRequest.post(ControlPaths.log).pipe(
        directoryHeader(dir),
        HttpClientRequest.bodyJson({ service: "fence-test", level: "info", message: "noop" }),
        Effect.flatMap(HttpClient.execute),
      )

      expect(read.status).toBe(200)
      expect(read.headers[FenceHeader]).toBeUndefined()
      expect(log.status).toBe(200)
      expect(log.headers[FenceHeader]).toBeUndefined()
    }),
  )

  it.live("serves path and VCS read endpoints", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* fs.writeFileString(path.join(dir, "changed.txt"), "hello")

      const [paths, vcs, diff] = yield* Effect.all(
        [
          HttpClientRequest.get(InstancePaths.path).pipe(directoryHeader(dir), HttpClient.execute),
          HttpClientRequest.get("/api/vcs").pipe(directoryHeader(dir), HttpClient.execute),
          HttpClientRequest.get("/api/vcs/diff").pipe(
            HttpClientRequest.setUrlParam("mode", "git"),
            directoryHeader(dir),
            HttpClient.execute,
          ),
        ],
        { concurrency: "unbounded" },
      )

      expect(paths.status).toBe(200)
      expect(yield* paths.json).toMatchObject({ directory: dir, worktree: dir })

      expect(vcs.status).toBe(200)
      expect(yield* vcs.json).toMatchObject({ data: { branch: expect.any(String) } })

      expect(diff.status).toBe(200)
      expect((yield* diff.json) as { data: unknown[] }).toMatchObject({
        data: expect.arrayContaining([expect.objectContaining({ file: "changed.txt", additions: 1, status: "added" })]),
      })
    }),
  )

  it.live("diagnoses the instance without contacting anything outside it", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const response = yield* HttpClientRequest.get(InstancePaths.diagnosis).pipe(
        directoryHeader(dir),
        HttpClient.execute,
      )
      expect(response.status).toBe(200)

      const body = (yield* response.json) as {
        overall: string
        headline: string
        signals: { id: string; label: string; status: string; detail?: string; action?: string }[]
      }

      for (const id of ["database", "scheduler", "storage"]) {
        expect(
          body.signals.map((signal) => signal.id),
          `missing the ${id} row`,
        ).toContain(id)
      }

      const configRow = body.signals.find((signal) => signal.id === "config-document")
      expect(configRow, "the config-document row is missing from a live diagnosis").toBeDefined()
      expect(configRow!.status).toBe("ok")

      for (const signal of body.signals.filter((row) => row.id.startsWith("provider:"))) {
        expect(signal.status, "a provider row was PROBED on plain open").not.toBe("ok")
      }

      expect(body.signals.some((signal) => signal.id === "updates")).toBe(false)

      for (const signal of body.signals) {
        if (signal.status === "ok") continue
        expect(signal.detail ?? signal.action, `${signal.id} says nothing a person can act on`).toBeTruthy()
      }
    }),
  )
})
