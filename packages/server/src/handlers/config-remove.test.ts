import { describe, expect, test } from "bun:test"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { ConfigCommand } from "@novaclaw/core/config/command"
import { ConfigReference } from "@novaclaw/core/config/reference"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { Effect, Layer, Schema } from "effect"
import { Authorization } from "@novaclaw/protocol/middleware/authorization"
import { SchemaErrorMiddleware } from "@novaclaw/protocol/middleware/schema-error"
import { Api } from "../api"
import { providedBy } from "./provided-by"
import { LocationMiddleware } from "../location"
import { AgentHandler } from "./agent"
import { CommandHandler } from "./command"
import { ReferenceHandler } from "./reference"


const decodeAgent = Schema.decodeUnknownSync(ConfigAgent.Info)
const decodeCommand = Schema.decodeUnknownSync(ConfigCommand.Info)
const decodeReference = Schema.decodeUnknownSync(ConfigReference.Entry)

const database = Database.layerFromPath(":memory:")


const stores = Layer.mergeAll(
  database,
  EventV2.layer.pipe(Layer.provide(database)),
  Layer.mergeAll(AgentConfigStore.layer, CommandConfigStore.layer, ReferenceConfigStore.layer).pipe(
    Layer.provide(database),
  ),
)

type RegisteredHandler = (request: { readonly params: Record<string, string> }) => Effect.Effect<unknown, unknown, any>

const middleware = Layer.mergeAll(
  Layer.succeed(
    LocationMiddleware,
    LocationMiddleware.of((effect) => effect as never),
  ),
  Layer.succeed(
    Authorization,
    Authorization.of((effect) => effect as never),
  ),
  Layer.succeed(
    SchemaErrorMiddleware,
    SchemaErrorMiddleware.of((effect) => effect as never),
  ),
)

async function registeredHandler(group: string, endpoint: string): Promise<RegisteredHandler> {
  const closed = providedBy(middleware)
  const layer: Layer.Layer<never> =
    group === "server.agent"
      ? closed(AgentHandler)
      : group === "server.command"
        ? closed(CommandHandler)
        : closed(ReferenceHandler)
  const context = await Effect.runPromise(Effect.scoped(Layer.build(layer)).pipe(Effect.provide(middleware)))
  const key = (Api.groups as Record<string, { readonly key: string }>)[group]!.key
  const built = context.mapUnsafe.get(key) as {
    readonly handlers: Map<string, { readonly handler: RegisteredHandler }>
  }
  const item = built.handlers.get(endpoint)
  expect(item, `${group} registered no handler for "${endpoint}" — the route would 404`).toBeDefined()
  return item!.handler
}

const run = <A>(effect: Effect.Effect<A, unknown, any>) =>
  Effect.runPromise(Effect.provide(effect, stores) as Effect.Effect<A>)

describe("the config remove routes", () => {
  test("every declared endpoint lives under /api/", () => {
    const stray: string[] = []
    for (const group of Object.values(
      Api.groups as Record<
        string,
        { readonly endpoints: Record<string, { readonly method: string; readonly path: string }> }
      >,
    ))
      for (const endpoint of Object.values(group.endpoints))
        if (!endpoint.path.startsWith("/api/")) stray.push(`${endpoint.method} ${endpoint.path}`)
    expect(stray).toEqual([])
  })

  test("the three remove endpoints are declared as DELETE under /api/", () => {
    const declared: Record<string, string> = {}
    for (const group of Object.values(
      Api.groups as Record<
        string,
        { readonly endpoints: Record<string, { readonly method: string; readonly path: string }> }
      >,
    ))
      for (const [name, endpoint] of Object.entries(group.endpoints))
        declared[name] = `${endpoint.method} ${endpoint.path}`
    expect(declared["agent.remove"]).toBe("DELETE /api/agent/:agentID")
    expect(declared["command.remove"]).toBe("DELETE /api/command/:name")
    expect(declared["reference.remove"]).toBe("DELETE /api/reference/:name")
  })

  test("agent.remove deletes the row AND clears a default that pointed at it", async () => {
    const handler = await registeredHandler("server.agent", "agent.remove")
    await run(
      Effect.gen(function* () {
        const store = yield* AgentConfigStore.Service
        yield* store.setLayers("reviewer", [decodeAgent({ description: "review things" })])
        yield* store.setDefault("reviewer")

        yield* handler({ params: { agentID: "reviewer" } })

        expect(Object.keys(yield* store.agents())).not.toContain("reviewer")
        expect(yield* store.getDefault()).toBeUndefined()
        yield* store.setDefaultIfEmpty("build")
        expect(yield* store.getDefault()).toBe("build")
      }),
    )
  })

  test("agent.remove REFRESHES the live roster, or the delete is durable but invisible", async () => {
    const handler = await registeredHandler("server.agent", "agent.remove")
    await run(
      Effect.gen(function* () {
        const store = yield* AgentConfigStore.Service
        yield* store.setLayers("reviewer", [decodeAgent({ description: "review things" })])
        let reloaded = 0
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* ConfigStoreWrite.registerReload("agents", () =>
              Effect.sync(() => {
                reloaded++
              }),
            )

            yield* handler({ params: { agentID: "reviewer" } })
          }),
        )

        expect(reloaded).toBe(1)
      }),
    )
  })

  test("agent.remove REFUSES the governing agent, with a 400 and the row intact", async () => {
    const handler = await registeredHandler("server.agent", "agent.remove")
    await run(
      Effect.gen(function* () {
        const store = yield* AgentConfigStore.Service
        yield* store.setLayers("nova", [decodeAgent({ description: "the CEO" })])
        yield* store.setDefault("nova")

        const outcome = yield* Effect.exit(handler({ params: { agentID: "nova" } }))

        expect(outcome._tag).toBe("Failure")
        expect(JSON.stringify(outcome)).toContain("governing agent")
        expect(Object.keys(yield* store.agents())).toContain("nova")
        expect(yield* store.getDefault()).toBe("nova")
      }),
    )
  })

  test("agent.remove leaves a default alone when it pointed at a DIFFERENT agent", async () => {
    const handler = await registeredHandler("server.agent", "agent.remove")
    await run(
      Effect.gen(function* () {
        const store = yield* AgentConfigStore.Service
        yield* store.setLayers("reviewer", [decodeAgent({ description: "review things" })])
        yield* store.setLayers("scribe", [decodeAgent({ description: "write things" })])
        yield* store.setDefault("scribe")

        yield* handler({ params: { agentID: "reviewer" } })

        expect(Object.keys(yield* store.agents())).toEqual(["scribe"])
        expect(yield* store.getDefault()).toBe("scribe")
      }),
    )
  })

  test("agent.remove on a name with no stored row is idempotent, not a failure", async () => {
    const handler = await registeredHandler("server.agent", "agent.remove")
    await run(
      Effect.gen(function* () {
        const store = yield* AgentConfigStore.Service
        yield* store.setDefault("build")
        yield* handler({ params: { agentID: "never-existed" } })
        expect(yield* store.isEmpty()).toBe(true)
        expect(yield* store.getDefault()).toBe("build")
      }),
    )
  })

  test("command.remove deletes the row and leaves every other command", async () => {
    const handler = await registeredHandler("server.command", "command.remove")
    await run(
      Effect.gen(function* () {
        const store = yield* CommandConfigStore.Service
        yield* store.setLayers("deploy", [decodeCommand({ template: "ship it" })])
        yield* store.setLayers("greet", [decodeCommand({ template: "hi" })])

        yield* handler({ params: { name: "deploy" } })

        expect(Object.keys(yield* store.commands())).toEqual(["greet"])
      }),
    )
  })

  test("reference.remove deletes the row and leaves every other alias", async () => {
    const handler = await registeredHandler("server.reference", "reference.remove")
    await run(
      Effect.gen(function* () {
        const store = yield* ReferenceConfigStore.Service
        yield* store.setLayers("docs", [decodeReference({ repository: "git@example.com:docs.git" })])
        yield* store.setLayers("notes", [decodeReference("../notes")])

        yield* handler({ params: { name: "docs" } })

        expect(Object.keys(yield* store.references())).toEqual(["notes"])
      }),
    )
  })
})
