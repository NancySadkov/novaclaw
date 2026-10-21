
import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Layer, Schema } from "effect"
import { Authorization } from "@novaclaw/protocol/middleware/authorization"
import { SchemaErrorMiddleware } from "@novaclaw/protocol/middleware/schema-error"
import { AgentV2 } from "@novaclaw/core/agent"
import { Database } from "@novaclaw/core/database/database"
import { AbsolutePath } from "@novaclaw/core/schema"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { FSUtil } from "@novaclaw/core/fs-util"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { ProjectV2 } from "@novaclaw/core/project"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionStore } from "@novaclaw/core/session/store"
import {
  EFFECTIVE_CONFIG_DEFAULTS,
  resolveConfig,
  SESSION_CONFIG_FIELD_KEYS,
  SESSION_CONFIG_FIELDS,
  type SessionConfig,
} from "@novaclaw/core/session/config-resolve"
import { Api } from "../api"
import { providedBy } from "./provided-by"
import { LocationMiddleware } from "../location"
import { SessionLocationMiddleware } from "../middleware/session-location"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"
import { SessionHandler } from "./session"
import { SESSION_HANDLER_NODES } from "./session-nodes"
import { resolvedConfigView } from "./session-config"

const DIRECTORY = AbsolutePath.make("C:/tmp/session-config-resolve")

const ROOT = "ses_root" as SessionSchema.ID
const MIDDLE = "ses_middle" as SessionSchema.ID
const LEAF = "ses_leaf" as SessionSchema.ID

const view = (...layers: readonly SessionConfig[]) =>
  resolvedConfigView([ROOT, MIDDLE, LEAF][layers.length - 1]!, [ROOT, MIDDLE, LEAF].slice(0, layers.length), layers)


describe("the wire is generated from SESSION_CONFIG_FIELDS, never hand-listed", () => {
  test("every descriptor field appears, and nothing else does", () => {
    const result = view({}, {}, {})
    expect(
      Object.keys(result.fields).sort(),
      "the response's field set drifted from the descriptor. `session-config.ts` must enumerate SESSION_CONFIG_FIELD_KEYS — a field it stops reporting is a field nobody can observe, which is how the fork defect ruling 8 came from hid.",
    ).toEqual([...SESSION_CONFIG_FIELD_KEYS].map(String).sort())
  })

  test("each field reports the descriptor's own merge strategy", () => {
    const result = view({})
    const wrong = SESSION_CONFIG_FIELD_KEYS.filter(
      (key) => result.fields[key]?.merge !== SESSION_CONFIG_FIELDS[key].merge,
    )
    expect(wrong.join(", "), "a field reported a merge strategy the descriptor does not declare").toBe("")
  })

  test("`permissionMode` is the ONLY narrowing field — the premise the narrowing cases below rest on", () => {
    const narrowing = SESSION_CONFIG_FIELD_KEYS.filter((key) => SESSION_CONFIG_FIELDS[key].merge === "narrow")
    expect(
      narrowing.map(String),
      "the set of narrowing fields changed. The narrowing cases below are written about permissionMode specifically; a second narrowing field needs its own case, not an inherited assumption.",
    ).toEqual(["permissionMode"])
  })

  test("`resolved` and `fields[key].value` are the same answer", () => {
    const result = view({ permissionMode: "ask", priority: 3 }, { agent: "reviewer" })
    const disagreed = SESSION_CONFIG_FIELD_KEYS.filter(
      (key) => !Object.is(result.resolved[key], result.fields[key]?.value),
    )
    expect(disagreed.join(", "), "`resolved` disagrees with `fields[key].value` — the wire carries two answers").toBe(
      "",
    )
  })

  test("the reported values ARE `resolveConfig`'s — the endpoint never re-implements the fold", () => {
    const chain: SessionConfig[] = [
      { permissionMode: "bypass", type: "goal-oriented", priority: 1 },
      { agent: "reviewer", safeMode: true },
      { permissionMode: "plan", priority: 9 },
    ]
    const expected = resolveConfig(EFFECTIVE_CONFIG_DEFAULTS, chain)
    const result = view(...chain)
    const wrong = SESSION_CONFIG_FIELD_KEYS.filter((key) => !Object.is(result.fields[key]?.value, expected[key]))
    expect(wrong.join(", "), "the endpoint's value disagrees with the keystone's own resolution").toBe("")
  })
})


describe("origin says WHICH ancestor supplied each field", () => {
  test("a field nobody declared has no origin and falls to the defaults", () => {
    const field = view({}, {}, {}).fields["agent"]!
    expect(field.origin, "a field no layer declared claimed an origin").toBeUndefined()
    expect(field.declaredBy).toEqual([])
    expect(field.value).toBeUndefined()
  })

  test("a default-valued field still has no origin — the default is not an ancestor", () => {
    const field = view({}, {}).fields["permissionMode"]!
    expect(field.value).toBe(EFFECTIVE_CONFIG_DEFAULTS.permissionMode)
    expect(field.origin, "the global default was attributed to a session").toBeUndefined()
    expect(view({}, {}).defaults["permissionMode"], "`defaults` must say what an absent origin means").toBe(
      EFFECTIVE_CONFIG_DEFAULTS.permissionMode,
    )
  })

  test("THE ITEM'S OWN CASE — the child ran under the INHERITED value, and you can see whose", () => {
    const result = view({ type: "goal-oriented" }, {})
    const field = result.fields["type"]!
    expect(field.value, "the child did not inherit the parent's thread type").toBe("goal-oriented")
    expect(field.origin, "the inherited value was not attributed to the ancestor that set it").toBe(ROOT)
    expect(field.declaredBy, "the child was reported as having declared a value it never set").toEqual([ROOT])
    expect(result.chain).toEqual([ROOT, MIDDLE])
  })

  test("an override moves the origin to the declaring layer, and both stay in declaredBy", () => {
    const field = view({ type: "goal-oriented" }, { type: "interactive" }).fields["type"]!
    expect(field.value).toBe("interactive")
    expect(field.origin).toBe(MIDDLE)
    expect(field.declaredBy).toEqual([ROOT, MIDDLE])
  })

  test("the DEEPEST change wins, not the first — a grandchild restoring the root's value owns it", () => {
    const field = view({ agent: "a" }, { agent: "b" }, { agent: "a" }).fields["agent"]!
    expect(field.value).toBe("a")
    expect(
      field.origin,
      "a scan that stopped at the first change would answer the root here, and the leaf is what actually set the value",
    ).toBe(LEAF)
    expect(field.declaredBy).toEqual([ROOT, MIDDLE, LEAF])
  })


  test("a child asking for MORE capability loses, and origin still points at the ancestor that bound it", () => {
    const field = view({ permissionMode: "plan" }, { permissionMode: "yolo" }).fields["permissionMode"]!
    expect(field.value, "narrowing was not applied — a child escalated past its parent").toBe("plan")
    expect(
      field.origin,
      "the losing child was reported as the origin. `declaredBy` is where a losing declaration belongs; `origin` is what the session RUNS with.",
    ).toBe(ROOT)
    expect(
      field.declaredBy,
      "the child's declaration vanished — a reader could not tell it tried and was clamped",
    ).toEqual([ROOT, MIDDLE])
    expect(field.merge, "the field did not report the strategy that explains the clamp").toBe("narrow")
  })

  test("a child asking for LESS capability wins, and origin follows it", () => {
    const field = view({ permissionMode: "yolo" }, { permissionMode: "plan" }).fields["permissionMode"]!
    expect(field.value).toBe("plan")
    expect(field.origin).toBe(MIDDLE)
    expect(field.declaredBy).toEqual([ROOT, MIDDLE])
  })

  test("the ROOT sets its mode freely — a root below the default is not clamped up to it", () => {
    const field = view({ permissionMode: "plan" }).fields["permissionMode"]!
    expect(field.value).toBe("plan")
    expect(field.origin).toBe(ROOT)
  })

  test("an explicit `false` is a stance with an origin, not an absence", () => {
    const field = view({ safeMode: true }, { safeMode: false }).fields["safeMode"]!
    expect(field.value, "an explicit OFF was read as inherit").toBe(false)
    expect(field.origin).toBe(MIDDLE)
    expect(field.declaredBy).toEqual([ROOT, MIDDLE])
  })
})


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

type ConfigHandlerFn = (request: {
  readonly params: { readonly sessionID: SessionSchema.ID }
}) => Effect.Effect<{ readonly data: unknown }, unknown, never>

const configEndpoint = () => {
  const groups = Api.groups as unknown as Record<
    string,
    {
      readonly key: string
      readonly endpoints: Record<string, { readonly name: string; readonly success?: Set<{ readonly ast?: unknown }> }>
    }
  >
  const group = groups["server.session.catalog"]
  expect(group, "the api no longer declares a `server.session.catalog` group — re-aim this file").toBeDefined()
  const endpoint = Object.values(group!.endpoints).find((item) => item.name === "session.config")
  expect(endpoint, "`session.config` is no longer declared — the route would 404").toBeDefined()
  const success = [...(endpoint!.success ?? [])].find((item) => item.ast !== undefined)
  expect(success, "`session.config` declares no success schema — nothing below would be checked").toBeDefined()
  return { key: group!.key, success: success! }
}

const withHandler = <A>(body: (call: ConfigHandlerFn) => Effect.Effect<A, unknown, any>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { key } = configEndpoint()
      const context = yield* Layer.build(providedBy(environment)(SessionHandler))
      const built = context.mapUnsafe.get(key) as {
        readonly handlers: Map<string, { readonly handler: ConfigHandlerFn }>
      }
      const item = built.handlers.get("session.config")
      expect(
        item,
        'server.session.catalog registered no handler for "session.config" — the route would 404',
      ).toBeDefined()
      return yield* body(item!.handler)
    }).pipe(Effect.scoped, Effect.provide(environment)) as Effect.Effect<A>,
  )

type Row = Record<string, unknown>

describe("GET /api/session/:id/config over a real parent and child", () => {
  test("the child's inherited fields are visible AND attributed to the parent", async () => {
    const result = await withHandler((call) =>
      Effect.gen(function* () {
        const sessions = yield* SessionV2.Service
        const parent = yield* sessions.create({
          location: { directory: DIRECTORY },
          agent: "build" as never,
          permissionMode: "ask",
          type: "goal-oriented",
        })
        const child = yield* sessions.create({
          location: { directory: DIRECTORY },
          parentID: parent.id,
          agent: AgentV2.ID.make("child-agent"),
          permissionMode: "yolo",
        })
        const stored = yield* sessions.get(child.id)
        const response = yield* call({ params: { sessionID: child.id } })
        return { parent, child, stored: stored as unknown as Row, data: response.data as Row }
      }),
    )

    const fields = result.data["fields"] as Record<string, Row>
    const resolved = result.data["resolved"] as Row

    expect(
      result.stored["type"],
      "the child's raw row carries a type, so this test is no longer about inheritance — re-aim it",
    ).toBeUndefined()

    expect(result.data["chain"], "the chain is not [root … session], root-first").toEqual([
      result.parent.id,
      result.child.id,
    ])

    expect(fields["type"]!["value"]).toBe("goal-oriented")
    expect(fields["type"]!["origin"]).toBe(result.parent.id)

    expect(fields["agent"]!["value"]).toBe("child-agent")
    expect(fields["agent"]!["origin"]).toBe(result.child.id)

    expect(fields["permissionMode"]!["value"], "the child escalated past its parent over HTTP").toBe("ask")
    expect(fields["permissionMode"]!["origin"]).toBe(result.parent.id)
    expect(fields["permissionMode"]!["declaredBy"]).toEqual([result.parent.id, result.child.id])
    expect(resolved["permissionMode"]).toBe("ask")
  })

  test("the response decodes against the schema `packages/protocol` declares", async () => {
    const { success } = configEndpoint()
    const data = await withHandler((call) =>
      Effect.gen(function* () {
        const sessions = yield* SessionV2.Service
        const parent = yield* sessions.create({
          location: { directory: DIRECTORY },
          agent: "build" as never,
          priority: 4,
        })
        const child = yield* sessions.create({ location: { directory: DIRECTORY }, parentID: parent.id })
        return yield* call({ params: { sessionID: child.id } })
      }),
    )
    expect(() => Schema.decodeUnknownSync(success as never)(data)).not.toThrow()
  })


  test("a session that does not exist is a 404, not a page of defaults", async () => {
    const failure = await withHandler((call) =>
      call({ params: { sessionID: "ses_nope" as SessionSchema.ID } }).pipe(Effect.flip),
    )
    expect((failure as { _tag?: string })._tag, "an unknown session did not produce SessionNotFoundError").toBe(
      "SessionNotFoundError",
    )
  })
})

describe("provenance beneath the entity", () => {


  test("a default the folder did NOT supply reads as the instance", () => {
    const view = resolvedConfigView("s1", ["s1"], [{}], layerWithAgent)
    expect(view.fields.safeMode?.source).toEqual({ kind: "instance" })
  })

  const layerWithAgent = {
    defaults: { ...EFFECTIVE_CONFIG_DEFAULTS, permissionMode: "plan" as const, safeMode: true },
    agent: { id: "veritas", applied: ["permissionMode"] },
  }

  test("a default the COLLEAGUE declared names the colleague", () => {
    const view = resolvedConfigView("s1", ["s1"], [{}], layerWithAgent)
    expect(view.fields.permissionMode?.source).toEqual({ kind: "agent", agentID: "veritas" })
  })

  test("a default the colleague did NOT declare still reads as the instance", () => {
    const view = resolvedConfigView("s1", ["s1"], [{}], layerWithAgent)
    expect(view.fields.safeMode?.source).toEqual({ kind: "instance" })
  })

  test("🔴 the FOLDER outranks the colleague on a field they both declared", () => {
    const both = {
      defaults: { ...EFFECTIVE_CONFIG_DEFAULTS, contextBudget: false },
      agent: { id: "veritas", applied: ["contextBudget"] },
    }
    const view = resolvedConfigView("s1", ["s1"], [{}], both)
    expect(view.fields.contextBudget?.source).toEqual({ kind: "agent", agentID: "veritas" })
  })

  test("🔴 a session that declares the component OUTRANKS the folder, and says so", () => {
    const view = resolvedConfigView("s1", ["s1"], [{ contextBudget: true }], layerWithAgent)
    expect(view.fields.contextBudget?.value).toBe(true)
    expect(view.fields.contextBudget?.origin).toBe("s1")
    expect(view.fields.contextBudget?.source).toBeUndefined()
  })

  test("a component nothing supplies has neither an origin nor a source", () => {
    const view = resolvedConfigView("s1", ["s1"], [{}], layerWithAgent)
    expect(view.fields.quality?.value).toBeUndefined()
    expect(view.fields.quality?.origin).toBeUndefined()
    expect(view.fields.quality?.source).toBeUndefined()
  })

  test("without a project layer every default reads as the instance", () => {
    const view = resolvedConfigView("s1", ["s1"], [{}])
    expect(view.fields.permissionMode?.source).toEqual({ kind: "instance" })
    expect(view.fields.contextBudget?.source).toBeUndefined()
  })
})
