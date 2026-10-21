
import { describe, expect, test } from "bun:test"
import { Effect, Layer, Schema } from "effect"
import { Authorization } from "@novaclaw/protocol/middleware/authorization"
import { SchemaErrorMiddleware } from "@novaclaw/protocol/middleware/schema-error"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { ProjectV2 } from "@novaclaw/core/project"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { FSUtil } from "@novaclaw/core/fs-util"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionFeature } from "@novaclaw/schema/session-feature"
import { SESSION_HANDLER_NODES } from "./session-nodes"
import { Api } from "../api"
import { providedBy } from "./provided-by"
import { LocationMiddleware } from "../location"
import { SessionLocationMiddleware } from "../middleware/session-location"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"
import { SessionHandler } from "./session"

const DIRECTORY = "C:/tmp/session-create-features"

const FEATURES = SessionFeature.Name.literals


const projects = Layer.succeed(
  ProjectV2.Service,
  ProjectV2.Service.of({ resolve: (directory) => Effect.succeed({ id: ProjectV2.ID.global, directory }) }),
)

const kernel = AppNodeBuilder.build(
  LayerNode.group([
    Database.node,
    EventV2.node,
    SessionProjector.node,
    SessionStore.node,
    ...SESSION_HANDLER_NODES,
    FSUtil.node,
  ]),
  [
    [Database.node, Database.layerFromPath(":memory:")],
    [ProjectV2.node, projects],
    [SessionExecution.node, SessionExecution.noopLayer],
  ],
)

const middleware = Layer.mergeAll(
  Layer.succeed(
    LocationMiddleware,
    LocationMiddleware.of((effect) => effect as never),
  ),
  Layer.succeed(
    SessionLocationMiddleware,
    SessionLocationMiddleware.of((effect) => effect as never),
  ),
  Layer.succeed(
    WorkspaceRoutingMiddleware,
    WorkspaceRoutingMiddleware.of((effect) => effect as never),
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

const environment = Layer.mergeAll(middleware, kernel)

type CreateHandler = (request: {
  readonly payload: unknown
}) => Effect.Effect<{ readonly data: SessionSchema.Info }, unknown, any>

const createEndpoint = () => {
  const groups = Api.groups as unknown as Record<
    string,
    {
      readonly key: string
      readonly endpoints: Record<
        string,
        { readonly name: string; readonly payload?: Map<string, { readonly schemas?: readonly unknown[] }> }
      >
    }
  >
  const group = groups["server.session.catalog"]
  expect(group, "the api no longer declares a `server.session.catalog` group — re-aim this file").toBeDefined()
  const endpoint = Object.values(group!.endpoints).find((item) => item.name === "session.create")
  expect(endpoint, "`session.create` is no longer declared — re-aim this file").toBeDefined()
  const json = endpoint!.payload?.get("application/json")
  expect(json?.schemas?.[0], "`session.create` declares no application/json payload schema").toBeDefined()
  return { key: group!.key, payload: json!.schemas![0] as never }
}

const decodeCreatePayload = (body: Record<string, unknown>) =>
  Schema.decodeUnknownSync(createEndpoint().payload)(body) as Record<string, unknown>

const withCreate = <A>(body: (create: CreateHandler) => Effect.Effect<A, unknown, any>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { key } = createEndpoint()
      const context = yield* Layer.build(providedBy(environment)(SessionHandler))
      const built = context.mapUnsafe.get(key) as {
        readonly handlers: Map<string, { readonly handler: CreateHandler }>
      }
      const item = built.handlers.get("session.create")
      expect(
        item,
        'server.session.catalog registered no handler for "session.create" — the route would 404',
      ).toBeDefined()
      return yield* body(item!.handler)
    }).pipe(Effect.scoped, Effect.provide(environment)) as Effect.Effect<A>,
  )

const createAndReload = (body: Record<string, unknown>) =>
  withCreate((create) =>
    Effect.gen(function* () {
      const response = yield* create({
        payload: decodeCreatePayload({ location: { directory: DIRECTORY }, agent: "build", ...body }),
      })
      const store = yield* SessionStore.Service
      const reloaded = yield* store.get(response.data.id)
      expect(reloaded, "the handler returned a session that is not in the store").toBeDefined()
      return {
        echoed: response.data as unknown as Record<string, unknown>,
        stored: reloaded as Record<string, unknown>,
      }
    }),
  )

describe("session.create carries every per-chat switch a draft can stage", () => {
  test("the kernel declares the eight switches this file is about", () => {
    expect(
      [...FEATURES].map(String).sort(),
      "SessionFeature.Name changed. Every case below iterates it, so they will keep passing over the NEW set — but a switch is only real once the payload schema (packages/protocol), the handler (./session.ts) AND the composer's create body (packages/app/.../prompt-input/submit.ts) all carry it. Check those three, then update this list.",
    ).toEqual(
      [
        "affective",
        "askBeforeChanges",
        "contextBudget",
        "shortChat",
        "quality",
        "safeMode",
        "surgicalEdits",
        "thinkingBudget",
      ].sort(),
    )
  })

  test("the protocol payload accepts every kernel feature name", () => {
    const missing: string[] = []
    for (const feature of FEATURES) {
      let decoded: Record<string, unknown> | undefined
      try {
        decoded = decodeCreatePayload({ location: { directory: DIRECTORY }, [feature]: true })
      } catch {
        missing.push(`${feature} (rejected by the payload schema)`)
        continue
      }
      if (decoded[feature] !== true) missing.push(`${feature} (stripped by the payload schema)`)
    }
    expect(
      missing.join(", "),
      "packages/protocol/src/groups/session.ts does not list these on the session.create payload — a draft that sets one is silently discarded",
    ).toBe("")
  })

  test("a create setting all eight persists all eight", async () => {
    const { echoed, stored } = await createAndReload(Object.fromEntries(FEATURES.map((name) => [name, true])))
    const lost = FEATURES.filter((name) => stored[name] !== true)
    expect(
      lost.join(", "),
      "these switches were set on the create and are NOT on the persisted session — three of them are RESTRICTIONS, so the product accepted a narrowing the agent never got (ruling 2)",
    ).toBe("")
    const unechoed = FEATURES.filter((name) => echoed[name] !== true)
    expect(unechoed.join(", "), "the created session's response omits switches the row carries").toBe("")
  })

  test("a create that sets nothing persists nothing — omission is inherit, never off", async () => {
    const { stored } = await createAndReload({})
    const invented = FEATURES.filter((name) => stored[name] !== undefined)
    expect(
      invented.join(", "),
      "the create INVENTED a stance for switches the user never touched — that is a default stamped into every new session, and it defeats inheritance",
    ).toBe("")
  })

  test("an explicit `false` survives as false, not as absent", async () => {
    const { stored } = await createAndReload(Object.fromEntries(FEATURES.map((name) => [name, false])))
    const lost = FEATURES.filter((name) => stored[name] !== false)
    expect(lost.join(", "), "an explicit OFF was dropped back to inherit — the user's stance was lost").toBe("")
  })

  test("safe mode ticked on a draft is on the session the moment it exists", async () => {
    const { stored } = await createAndReload({ safeMode: true })
    expect(
      stored["safeMode"],
      "safe mode did not survive create — `agent-jail.ts` tells the user to turn this off in Tuning, so it has to be possible to turn it ON there",
    ).toBe(true)
    expect(stored["askBeforeChanges"], "setting one switch invented a stance for another").toBeUndefined()
  })

  test("a device affinity set on create reaches the persisted session", async () => {
    const { echoed, stored } = await createAndReload({ device: "spark" })
    expect(
      stored["device"],
      "the device affinity did not survive create — check the payload schema (packages/protocol) and the handler's forward list",
    ).toBe("spark")
    expect(echoed["device"], "the created session's response omits the device the row carries").toBe("spark")
  })

  test("a create that names no device stays absent, so the runner derives one", async () => {
    const { stored } = await createAndReload({})
    expect(
      stored["device"],
      "the create INVENTED a device affinity — absent must mean inherit-then-derive, never a stamped default",
    ).toBeUndefined()
  })

  test("a control binding set on create reaches the persisted session", async () => {
    const { echoed, stored } = await createAndReload({ controlBinding: ":99" })
    expect(stored["controlBinding"], "the create payload or handler discarded the control binding").toBe(":99")
    expect(echoed["controlBinding"], "the created session response omitted its control binding").toBe(":99")
  })

  test("a create with no control binding stays sparse for parent and instance fallback", async () => {
    const { stored } = await createAndReload({})
    expect(stored["controlBinding"]).toBeUndefined()
  })

  test("an operator responder set on create reaches the persisted session", async () => {
    const { echoed, stored } = await createAndReload({ responder: "operator" })
    expect(stored["responder"], "the create payload or handler discarded the responder").toBe("operator")
    expect(echoed["responder"], "the created session's response omits the responder the row carries").toBe("operator")
  })

  test("a create that names no responder stays absent", async () => {
    const { stored } = await createAndReload({})
    expect(stored["responder"], "the create invented a responder instead of inheriting one").toBeUndefined()
  })

  test("NC-SEC-012: `permission` is no longer a create field and cannot restrict anything", async () => {
    const ruleset = [{ permission: "bash", pattern: "*", action: "deny" }]

    const decoded = decodeCreatePayload({ title: "denied", permission: ruleset })
    expect(
      decoded["permission"],
      "`session.create` declares a `permission` payload member again — the handler does not read one, so the caller's deny would be accepted and discarded",
    ).toBeUndefined()

    expect(decoded["title"], "the payload decode dropped a field it does declare").toBe("denied")

    const { echoed, stored } = await createAndReload({ title: "denied", permission: ruleset })
    expect(stored["permission"], "a permission ruleset reached the session row").toBeUndefined()
    expect(echoed["permission"], "the create response echoed a permission ruleset").toBeUndefined()
    expect(stored["title"], "the create that carried an obsolete field failed instead of ignoring it").toBe("denied")
  })
})
