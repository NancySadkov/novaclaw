
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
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
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionV2 } from "@novaclaw/core/session"
import { SESSION_HANDLER_NODES } from "./session-nodes"
import { Api } from "../api"
import { providedBy } from "./provided-by"
import { LocationMiddleware } from "../location"
import { SessionLocationMiddleware } from "../middleware/session-location"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"
import { MessageHandler } from "./message"

let ROOT = ""
let PROJECT = ""
let OUTSIDE = ""

beforeAll(async () => {
  ROOT = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nc-sec-017-")))
  PROJECT = path.join(ROOT, "project")
  OUTSIDE = path.join(ROOT, "outside")
  await fs.mkdir(PROJECT, { recursive: true })
  await fs.mkdir(OUTSIDE, { recursive: true })
})

afterAll(async () => {
  if (ROOT) await fs.rm(ROOT, { recursive: true, force: true })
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

const exportEndpoint = () => {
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
  const group = groups["server.message"]
  expect(group, "the api no longer declares a `server.message` group — re-aim this file").toBeDefined()
  const endpoint = Object.values(group!.endpoints).find((item) => item.name === "session.exportMarkdown")
  expect(endpoint, "`session.exportMarkdown` is no longer declared — re-aim this file").toBeDefined()
  const json = endpoint!.payload?.get("application/json")
  expect(json?.schemas?.[0], "`session.exportMarkdown` declares no application/json payload schema").toBeDefined()
  return { key: group!.key, payload: json!.schemas![0] as never }
}

const decodePayload = (body: Record<string, unknown>) =>
  Schema.decodeUnknownSync(exportEndpoint().payload)(body) as Record<string, unknown>

type ExportHandler = (request: {
  readonly params: { readonly sessionID: string }
  readonly payload: unknown
}) => Effect.Effect<{ readonly path: string; readonly messageCount: number }, unknown, any>

const exportWith = (body: Record<string, unknown>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { key } = exportEndpoint()
      const session = yield* SessionV2.Service
      const created = yield* session.create({
        location: { directory: PROJECT } as never,
        agent: "build" as never,
        title: "export me",
      })
      const context = yield* Layer.build(providedBy(environment)(MessageHandler))
      const built = context.mapUnsafe.get(key) as {
        readonly handlers: Map<string, { readonly handler: ExportHandler }>
      }
      const item = built.handlers.get("session.exportMarkdown")
      expect(
        item,
        'server.message registered no handler for "session.exportMarkdown" — the route would 404',
      ).toBeDefined()
      return yield* item!.handler({ params: { sessionID: created.id }, payload: decodePayload(body) }).pipe(
        Effect.map((ok) => ({ ok: true as const, ...ok })),
        Effect.catchCause((cause) => Effect.succeed({ ok: false as const, error: String(cause) })),
      )
    }).pipe(Effect.scoped, Effect.provide(environment)) as Effect.Effect<
      { ok: true; path: string } | { ok: false; error: string }
    >,
  )

const listing = (dir: string) => fs.readdir(dir).then((names) => names.sort())

describe("session.exportMarkdown writes inside the session's own project folder", () => {
  test("🔴 an absolute destination is refused and nothing is created outside the project", async () => {
    const before = await listing(OUTSIDE)
    const result = await exportWith({ directory: OUTSIDE })
    expect(result.ok, "an absolute server path was accepted as an export destination").toBe(false)
    expect(await listing(OUTSIDE)).toEqual(before)
  })

  test("🔴 a relative `..` destination is refused and nothing is created outside the project", async () => {
    const before = await listing(OUTSIDE)
    const result = await exportWith({ directory: path.join("..", "outside") })
    expect(result.ok).toBe(false)
    expect(await listing(OUTSIDE)).toEqual(before)
  })

  test("🔴 an existing file is never truncated — the export lands beside it", async () => {
    const notes = path.join(PROJECT, "keep.md")
    await fs.writeFile(notes, "PRECIOUS", "utf8")

    const first = await exportWith({ filename: "keep.md" })
    expect(first.ok).toBe(true)
    expect(await fs.readFile(notes, "utf8"), "the export replaced an existing file").toBe("PRECIOUS")
    if (!first.ok) throw new Error("unreachable")
    expect(path.basename(first.path)).toBe("keep (2).md")
    expect(await fs.readFile(first.path, "utf8")).toContain("export me")
  })

  test("an ordinary relative export, and an omitted destination, both succeed inside the project", async () => {
    const nested = await exportWith({ directory: path.join("exports", "chats"), filename: "nested" })
    expect(nested.ok, "a legitimate project-relative export was refused").toBe(true)
    if (!nested.ok) throw new Error("unreachable")
    expect(FSUtil.containsCanonical(PROJECT, nested.path)).toBe(true)
    expect(path.basename(nested.path)).toBe("nested.md")
    expect(await fs.readFile(nested.path, "utf8")).toContain("export me")

    const rooted = await exportWith({ filename: "at-the-root" })
    expect(rooted.ok, "an export with no destination was refused").toBe(true)
    if (!rooted.ok) throw new Error("unreachable")
    expect(path.dirname(rooted.path)).toBe(PROJECT)
  })
})
