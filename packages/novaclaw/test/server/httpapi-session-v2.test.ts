
import { AgentV2 } from "@novaclaw/core/agent"
import fs from "node:fs/promises"
import fsSync from "node:fs"
import { afterEach, describe, expect } from "bun:test"
import { Deferred, Effect, Layer } from "effect"
import type * as Scope from "effect/Scope"
import { HttpServer } from "effect/unstable/http"
import { ChildProcessSpawner } from "effect/unstable/process"
import { FSUtil } from "@novaclaw/core/fs-util"
import { CrossSpawnSpawner } from "@novaclaw/core/cross-spawn-spawner"
import { createNovaclawClient } from "@novaclaw/sdk/v2"
import { InstanceBootstrap } from "../../src/project/bootstrap-service"
import { InstanceStore } from "../../src/project/instance-store"
import { SessionID } from "../../src/session/schema"
import { TestLLMServer } from "../lib/llm-server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdirScoped } from "../fixture/fixture"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"
import { testProviderConfig } from "../lib/test-provider"
import { Database } from "@novaclaw/core/database/database"
import { httpApiLayer } from "./httpapi-layer"

const noopBootstrap = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
const it = testEffect(
  Layer.mergeAll(
    FSUtil.defaultLayer,
    CrossSpawnSpawner.defaultLayer,
    InstanceStore.defaultLayer.pipe(Layer.provide(noopBootstrap)),
    Database.defaultLayer,
    httpApiLayer,
  ),
)

type Sdk = ReturnType<typeof createNovaclawClient>
type TestServices =
  | FSUtil.Service
  | ChildProcessSpawner.ChildProcessSpawner
  | InstanceStore.Service
  | Database.Service
  | HttpServer.HttpServer
type TestScope = Scope.Scope | TestServices

function serverFetch() {
  return HttpServer.HttpServer.use((server) =>
    Effect.sync(() => {
      const baseUrl = HttpServer.formatAddress(server.address)
      return Object.assign(
        async (request: RequestInfo | URL, init?: RequestInit) => {
          const source = request instanceof Request ? request : new Request(request, init)
          const url = new URL(source.url)
          return globalThis.fetch(new Request(new URL(`${url.pathname}${url.search}`, baseUrl), source))
        },
        { preconnect: globalThis.fetch.preconnect },
      ) satisfies typeof globalThis.fetch
    }),
  )
}

function client(directory: string) {
  return serverFetch().pipe(
    Effect.map((fetch) => createNovaclawClient({ baseUrl: "http://localhost", directory, fetch })),
  )
}

function withFakeLlm<A, E>(
  run: (input: { sdk: Sdk; directory: string; llm: TestLLMServer["Service"] }) => Effect.Effect<A, E, TestScope>,
) {
  return Effect.gen(function* () {
    const llm = yield* TestLLMServer
    const directory = yield* tmpdirScoped({
      git: true,
      config: testProviderConfig(llm.url),
    })
    return yield* run({ sdk: yield* client(directory), directory, llm })
  }).pipe(Effect.provide(TestLLMServer.layer))
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}


afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

describe("promptAsync routes to the V2 native engine (F1b: one engine)", () => {
  it.live(
    "fresh session + model routes promptAsync to V2 and stays live until Stop",
    () =>
      withFakeLlm(({ sdk, directory, llm }) =>
        Effect.gen(function* () {
          yield* llm.text("v2 hello back", { usage: { input: 5, output: 3 } })

          const session = yield* Effect.promise(() =>
            sdk.v2.session.create({
              agent: AgentV2.BUILD_ID,
              title: "v2 reroute",
            }),
          )
          const sessionID = String(record(record(session.data).data).id)

          const controller = new AbortController()
          yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()))
          const events = yield* Effect.promise(() => sdk.v2.event.subscribe({ signal: controller.signal }))
          yield* Effect.addFinalizer(() =>
            Effect.promise(async () => void (await events.stream.return?.(undefined))).pipe(Effect.ignore),
          )

          const ready = yield* Deferred.make<void>()
          const sawPrompted = yield* Deferred.make<void>()
          const sawPromptedAgain = yield* Deferred.make<void>()
          const sawBusy = yield* Deferred.make<void>()
          const sawIdle = yield* Deferred.make<void>()

          let promptedCount = 0
          yield* Effect.promise(async () => {
            for await (const event of events.stream) {
              const payload = record(record(event).payload ?? event)
              const type = payload.type
              if (type === "server.connected") Deferred.doneUnsafe(ready, Effect.void)
              if (type === "session.next.prompt.admitted") {
                promptedCount++
                if (promptedCount === 1) Deferred.doneUnsafe(sawPrompted, Effect.void)
                if (promptedCount >= 2) Deferred.doneUnsafe(sawPromptedAgain, Effect.void)
              }
              if (type === "session.status" && record(record(payload.data).status).type === "busy")
                Deferred.doneUnsafe(sawBusy, Effect.void)
              if (type === "session.status" && record(record(payload.data).status).type === "idle")
                Deferred.doneUnsafe(sawIdle, Effect.void)
            }
          }).pipe(Effect.forkScoped)

          yield* awaitWithTimeout(Deferred.await(ready), "no server.connected", "3 seconds")

          const prompt = yield* Effect.promise(() =>
            sdk.v2.session
              .switchModel({ sessionID, model: { providerID: "test", id: "test-model" } })
              .then(() => sdk.v2.session.prompt({ sessionID, prompt: { text: "v2 please" } })),
          )
          expect(prompt.response.status).toBe(200)

          yield* awaitWithTimeout(Deferred.await(sawBusy), "no busy status", "5 seconds")
          yield* awaitWithTimeout(
            Deferred.await(sawPrompted),
            "session.next.prompt.admitted not seen — not routed to V2",
            "10 seconds",
          )
          const second = yield* Effect.promise(() => sdk.v2.session.prompt({ sessionID, prompt: { text: "v2 again" } }))
          expect(second.response.status).toBe(200)
          yield* awaitWithTimeout(Deferred.await(sawPromptedAgain), "second prompt did not route to V2", "10 seconds")
          expect((yield* Deferred.poll(sawIdle))._tag).toBe("None")
          const stopped = yield* Effect.promise(() => sdk.v2.session.interrupt({ sessionID }))
          expect(stopped.response.status).toBe(204)
          yield* awaitWithTimeout(Deferred.await(sawIdle), "explicit Stop did not settle status", "10 seconds")

          const native = yield* pollWithTimeout(
            Effect.promise(() => sdk.v2.session.messages({ sessionID })).pipe(
              Effect.map((response) => {
                const count = response.data?.data?.length ?? 0
                return count > 0 ? count : undefined
              }),
            ),
            "native message endpoint returned no rows",
            "10 seconds",
          )
          expect(native).toBeGreaterThan(0)

          const summarizeStatus = yield* Effect.promise(async () => {
            const result = await sdk.v2.session.compact({
              sessionID,
            })
            return result.response.status
          })
          expect(summarizeStatus).toBe(204)
        }),
      ),
    30_000,
  )

  it.live(
    "🔴 a session whose working folder is deleted keeps running, in a scratch folder",
    () =>
      withFakeLlm(({ sdk, directory }) =>
        Effect.gen(function* () {
          const created = yield* Effect.promise(() =>
            sdk.v2.session.create({ agent: AgentV2.BUILD_ID, title: "folder goes away" }),
          )
          const sessionID = String(record(record(created.data).data).id)

          yield* Effect.promise(() => fs.rm(directory, { recursive: true, force: true }))

          const prompted = yield* Effect.promise(() =>
            sdk.v2.session.prompt({ sessionID, prompt: { text: "still here?" } }),
          )
          expect(prompted.response.status).toBe(200)

          const moved = yield* pollWithTimeout(
            Effect.promise(() => sdk.v2.session.get({ sessionID })).pipe(
              Effect.map((response) => {
                const where = String(record(record(record(response.data).data).location).directory ?? "")
                return where && where !== directory ? where : undefined
              }),
            ),
            "the session never moved out of its deleted folder",
            "20 seconds",
          )
          expect(moved).toContain("scratch")
          expect(moved).toContain(sessionID)
          expect(fsSync.existsSync(moved)).toBe(true)

          const listed = yield* Effect.promise(() => sdk.v2.session.list({ directory }))
          expect(listed.response.status).toBe(200)
          const payload = record(listed.data).data
          const sessions: unknown[] = Array.isArray(payload) ? payload : []
          expect(sessions.some((item) => String(record(item).id) === sessionID)).toBe(true)
        }),
      ),
    30_000,
  )

  // F1g: Case (b) ("a session with pre-existing LEGACY rows also routes V2") retired with the
  // `message`/`part` tables — legacy transcripts can no longer be seeded, and the one-engine
  // routing it proved is covered by Case (a) above.
})

describe("native session twins (V1-nuke A0)", () => {
  it.live(
    "children/update/todo/fork/remove round-trip natively",
    () =>
      withFakeLlm(({ sdk, directory }) =>
        Effect.gen(function* () {
          const created = yield* Effect.promise(() =>
            sdk.v2.session.create({ agent: AgentV2.BUILD_ID, location: { directory } }),
          )
          const sessionID = String(record(record(created.data).data).id)
          expect(sessionID).toStartWith("ses_")

          const kids0 = yield* Effect.promise(() => sdk.v2.session.children({ sessionID }))
          expect(kids0.data?.data?.length ?? -1).toBe(0)

          const renamed = yield* Effect.promise(() => sdk.v2.session.update({ sessionID, title: "renamed-a0" }))
          expect(record(record(renamed.data).data).title).toBe("renamed-a0")

          const todos = yield* Effect.promise(() => sdk.v2.session.todo({ sessionID }))
          expect(todos.data?.data?.length ?? -1).toBe(0)

          const forked = yield* Effect.promise(() => sdk.v2.session.fork({ sessionID }))
          const forkedID = String(record(record(forked.data).data).id)
          expect(forkedID).toStartWith("ses_")
          expect(forkedID).not.toBe(sessionID)

          const removed = yield* Effect.promise(
            async () => (await sdk.v2.session.remove({ sessionID })).response.status,
          )
          expect(removed).toBe(204)
          const gone = yield* Effect.promise(async () => (await sdk.v2.session.get({ sessionID })).response.status)
          expect(gone).toBe(404)
        }),
      ),
    30_000,
  )
})
