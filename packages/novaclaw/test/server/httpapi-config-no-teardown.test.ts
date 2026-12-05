import { afterEach, describe, expect } from "bun:test"
import { Effect } from "effect"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { createNovaclawClient } from "@novaclaw/sdk/v2"
import { GlobalBus, type GlobalEvent } from "@/bus/global"
import { Server } from "../../src/server/server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { it } from "../lib/effect"


function app() {
  return Server.Default().app
}

function globalClient() {
  return createNovaclawClient({
    baseUrl: "http://test",
    fetch: ((request: Request) => app().fetch(request)) as unknown as typeof fetch,
  })
}

const AGENT = "agt_b7b7b7b7b7b7b7b7"

const tmpdirEffect = (options: Parameters<typeof tmpdir>[0]) =>
  Effect.acquireRelease(
    Effect.promise(() => tmpdir(options)),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  )

const watchDisposals = (directory: string) =>
  Effect.gen(function* () {
    const seen: string[] = []
    const handler = (event: GlobalEvent) => {
      if (event.payload.type === "server.instance.disposed" && event.directory === directory) seen.push(event.directory)
    }
    GlobalBus.on("event", handler)
    yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", handler)))
    return seen
  })

const patchConfig = (directory: string, body: unknown) =>
  Effect.promise(() =>
    Promise.resolve(
      app().request("/config", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-novaclaw-directory": directory },
        body: JSON.stringify(body),
      }),
    ),
  )

const listAgents = (directory: string) =>
  Effect.gen(function* () {
    const response = yield* Effect.promise(() =>
      Promise.resolve(app().request("/agent", { headers: { "x-novaclaw-directory": directory } })),
    )
    expect(response.status).toBe(200)
    return (yield* Effect.promise(() => response.json())) as { name: string; description?: string }[]
  })

const describedAs = (agents: { name: string; description?: string }[]) =>
  agents.find((agent) => agent.name === AGENT)?.description

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

describe("config mutations no longer tear the instance down", () => {
  it.live(
    "the write applies through the live location graph and NOTHING is disposed",
    Effect.gen(function* () {
      const tmp = yield* tmpdirEffect({ config: { agents: { [AGENT]: { description: "before" } } } })
      const disposals = yield* watchDisposals(tmp.path)

      expect(describedAs(yield* listAgents(tmp.path))).toBe("before")
      const registeredWhileBooted = ConfigStoreWrite.registeredReloads("agents")
      expect(registeredWhileBooted).toBeGreaterThan(0)

      const response = yield* patchConfig(tmp.path, { agents: { [AGENT]: { description: "after" } } })
      expect(response.status).toBe(200)

      expect(disposals).toEqual([])

      expect(describedAs(yield* listAgents(tmp.path))).toBe("after")

      const sdk = globalClient()
      const global = yield* Effect.promise(() =>
        sdk.global.config.update({ configInfo: { agents: { [AGENT]: { description: "global" } } } }),
      )
      expect(global.response.status).toBe(200)
      expect(global.data?.agents?.[AGENT]?.description).toBe("global")
      expect(describedAs(yield* listAgents(tmp.path))).toBe("global")
      expect(disposals).toEqual([])

      const again = yield* Effect.promise(() =>
        sdk.global.config.update({ configInfo: { agents: { [AGENT]: { description: "again" } } } }),
      )
      expect(again.response.status).toBe(200)
      expect(again.data?.agents?.[AGENT]?.description).toBe("again")
      expect(describedAs(yield* listAgents(tmp.path))).toBe("again")
      expect(disposals).toEqual([])

      yield* Effect.promise(() => disposeAllInstances())
      expect(disposals).toEqual([tmp.path])
      expect(ConfigStoreWrite.registeredReloads("agents")).toBeLessThan(registeredWhileBooted)
    }),
  )
})
