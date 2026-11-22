
import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const PREVIOUS_SCRATCH_ROOT = process.env["NOVACLAW_SCRATCH_ROOT"]
const SCRATCH_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-agent-location-"))
process.env["NOVACLAW_SCRATCH_ROOT"] = SCRATCH_ROOT
afterAll(() => {
  if (PREVIOUS_SCRATCH_ROOT === undefined) delete process.env["NOVACLAW_SCRATCH_ROOT"]
  else process.env["NOVACLAW_SCRATCH_ROOT"] = PREVIOUS_SCRATCH_ROOT
})

import { Effect, Layer, Schema } from "effect"
import { Authorization } from "@novaclaw/protocol/middleware/authorization"
import { SchemaErrorMiddleware } from "@novaclaw/protocol/middleware/schema-error"
import { AgentV2 } from "@novaclaw/core/agent"
import { AgentWorkspace } from "@novaclaw/core/agent/workspace"
import { Scratch } from "@novaclaw/core/scratch"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { ProjectV2 } from "@novaclaw/core/project"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { FSUtil } from "@novaclaw/core/fs-util"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionStore } from "@novaclaw/core/session/store"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SESSION_HANDLER_NODES } from "./session-nodes"
import { Api } from "../api"
import { providedBy } from "./provided-by"
import { LocationMiddleware } from "../location"
import { SessionLocationMiddleware } from "../middleware/session-location"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"
import { SessionHandler } from "./session"

const norm = (directory: string) => path.resolve(directory)

const REQUEST_DIRECTORY = "C:/tmp/session-agent-location/caller"

const ASSIGNED_PROJECT = "C:/tmp/session-agent-location/books"

const ASSIGNED = "daedalus"
const UNASSIGNED = "myron"
const PURE_CHAT = "xenia"
const PROMOTED = "ariadne"
const PROMOTED_PROJECT = "C:/tmp/session-agent-location/elara"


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
    AgentV2.node,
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

const callerAt = (directory: string) =>
  Location.Service.of({
    directory: AbsolutePath.make(directory),
    root: AbsolutePath.make(directory),
    origin: "global",
  })

const seedRoster = Effect.gen(function* () {
  const agents = yield* AgentV2.Service
  yield* agents.transform((editor) => {
    editor.update(AgentV2.ID.make(ASSIGNED), (agent) => {
      agent.name = "Daedalus"
      agent.mode = "primary"
      agent.directory = ASSIGNED_PROJECT
    })
    editor.update(AgentV2.ID.make(UNASSIGNED), (agent) => {
      agent.name = "Myron"
      agent.mode = "primary"
    })
    editor.update(AgentV2.ID.make(PURE_CHAT), (agent) => {
      agent.name = "Xenia"
      agent.mode = "primary"
      agent.directory = ASSIGNED_PROJECT
      agent.kind = "chat"
    })
    editor.update(AgentV2.ID.make(PROMOTED), (agent) => {
      agent.name = "Elara"
      agent.mode = "primary"
      agent.kind = "agent"
      agent.directory = PROMOTED_PROJECT
    })
  })
})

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
      yield* seedRoster
      return yield* body(item!.handler)
    }).pipe(Effect.scoped, Effect.provide(environment)) as Effect.Effect<A>,
  )

const createFrom = (create: CreateHandler, body: Record<string, unknown>, from = REQUEST_DIRECTORY) =>
  Effect.gen(function* () {
    const response = yield* create({ payload: decodeCreatePayload(body) }).pipe(
      Effect.provideService(Location.Service, callerAt(from)),
    )
    const store = yield* SessionStore.Service
    const reloaded = yield* store.get(response.data.id)
    expect(reloaded, "the handler returned a session that is not in the store").toBeDefined()
    return {
      id: response.data.id,
      echoed: response.data.location.directory as string,
      stored: (reloaded as unknown as { readonly location: { readonly directory: string } }).location.directory,
    }
  })

describe("a new chat lands in the colleague's own folder", () => {
  test("🔴 assigned → the project; unassigned → its OWN scratch; and neither is the caller's folder", async () => {
    const { assigned, unassigned } = await withCreate((create) =>
      Effect.gen(function* () {
        const assigned = yield* createFrom(create, { agent: ASSIGNED })
        const unassigned = yield* createFrom(create, { agent: UNASSIGNED })
        return { assigned, unassigned }
      }),
    )

    expect(
      norm(assigned.stored),
      "a colleague with a configured folder got a chat somewhere else — the create ignored `agents.<id>.directory`, which is the whole of what the folder picker writes",
    ).toBe(norm(ASSIGNED_PROJECT))
    expect(
      norm(unassigned.stored),
      "a colleague with no configured folder did not get its OWN scratch — a roster sharing one scratch dir is a filing cabinet with no drawers",
    ).toBe(norm(Scratch.forAgent(UNASSIGNED)))

    expect(
      norm(assigned.stored),
      "both colleagues landed in the same folder — the resolution is not keyed on the agent",
    ).not.toBe(norm(unassigned.stored))
    for (const [who, landed] of [
      [ASSIGNED, assigned.stored],
      [UNASSIGNED, unassigned.stored],
    ] as const)
      expect(
        norm(landed),
        `${who}'s chat was filed in the CALLER's directory — the request's location was used where the colleague's folder should have been`,
      ).not.toBe(norm(REQUEST_DIRECTORY))

    expect(norm(assigned.echoed), "the create response echoed a folder the row does not carry").toBe(
      norm(assigned.stored),
    )
    expect(norm(unassigned.echoed), "the create response echoed a folder the row does not carry").toBe(
      norm(unassigned.stored),
    )
  })

  test("the folder on the row is exactly what `AgentWorkspace.folderFor` says it is", async () => {
    const landed = await withCreate((create) =>
      Effect.gen(function* () {
        const assigned = yield* createFrom(create, { agent: ASSIGNED })
        const unassigned = yield* createFrom(create, { agent: UNASSIGNED })
        return { assigned: assigned.stored, unassigned: unassigned.stored }
      }),
    )

    expect(norm(landed.assigned)).toBe(
      norm(AgentWorkspace.folderFor({ agentID: ASSIGNED, directory: ASSIGNED_PROJECT, kind: "agent" })),
    )
    expect(norm(landed.unassigned)).toBe(
      norm(AgentWorkspace.folderFor({ agentID: UNASSIGNED, directory: undefined, kind: "agent" })),
    )
  })

  test("the unassigned colleague's scratch folder EXISTS on disk after the create", async () => {
    await withCreate((create) => createFrom(create, { agent: UNASSIGNED }))
    expect(
      fs.existsSync(Scratch.forAgent(UNASSIGNED)),
      "the colleague's own workspace was named on the row and never created — the first tool call lands in a folder that is not there",
    ).toBe(true)
  })

  test("🔴 a former Chat officer made an Agent gets its project, even though it still carries the retired chat flag", async () => {
    const landed = await withCreate((create) => createFrom(create, { agent: PROMOTED }))
    expect(
      norm(landed.stored),
      "an Agent-kind officer was filed in scratch because the retired shortChat flag outranked its kind",
    ).toBe(norm(PROMOTED_PROJECT))
  })

  test("a pure Chat officer ignores a stale project assignment", async () => {
    const landed = await withCreate((create) => createFrom(create, { agent: PURE_CHAT }))
    expect(norm(landed.stored)).toBe(norm(Scratch.forAgent(PURE_CHAT)))
    expect(norm(landed.stored)).not.toBe(norm(ASSIGNED_PROJECT))
  })

  test("a posture is not a colleague — the request's own folder is used, and no `scratch/build` appears", async () => {
    const landed = await withCreate((create) => createFrom(create, { agent: "build" }))
    expect(
      norm(landed.stored),
      "a `build` chat was filed in a posture's scratch folder — a posture has no workspace to be filed in",
    ).toBe(norm(REQUEST_DIRECTORY))
    expect(fs.existsSync(Scratch.forAgent("build"))).toBe(false)
  })

  test("an explicit location still wins — and that is exactly how a colleague's folder gets discarded", async () => {
    const elsewhere = "C:/tmp/session-agent-location/elsewhere"
    const landed = await withCreate((create) =>
      createFrom(create, { agent: ASSIGNED, location: { directory: elsewhere } }),
    )
    expect(
      norm(landed.stored),
      "the payload's explicit location was overridden — `novaclaw run` in a project directory would start working in the colleague's folder instead",
    ).toBe(norm(elsewhere))
  })
})
