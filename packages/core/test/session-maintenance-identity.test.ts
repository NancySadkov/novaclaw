import { describe, expect, test } from "bun:test"
import { Effect, Layer, Stream } from "effect"
import { eq } from "drizzle-orm"
import { LLMClient, Model, type LLMClientShape } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { LayerNodePlatform } from "@novaclaw/core/effect/app-node-platform"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { EventTable } from "@novaclaw/core/event/sql"
import { Location } from "@novaclaw/core/location"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionMaintenance } from "@novaclaw/core/session/runner/maintenance"
import { SessionRunnerModel } from "@novaclaw/core/session/runner/model"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionTable } from "@novaclaw/core/session/sql"
import { Snapshot } from "@novaclaw/core/snapshot"
import { runBounded } from "./fixture/bounded"


const MAINTENANCE_SESSION = SessionV2.ID.make("ses_maintenance_identity")

const model = Model.make({ id: "identity-model", provider: "harness", route: OpenAIChat.route })

const clientLayer = Layer.succeed(
  LLMClient.Service,
  LLMClient.Service.of({
    prepare: () => Effect.die("unused"),
    stream: (() => Stream.fromIterable([])) as unknown as LLMClientShape["stream"],
    generate: () => Effect.die("unused"),
  }),
)

const graph = () =>
  AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node, SessionProjector.node, SessionMaintenance.node]), [
    [LayerNodePlatform.llmClient, clientLayer],
    [SessionRunnerModel.node, SessionRunnerModel.layerWith(() => Effect.succeed(model))],
    [Snapshot.node, Snapshot.noopLayer],
    [Location.node, Location.boundNode({ directory: AbsolutePath.make("/project") })],
  ]) as Layer.Layer<Database.Service | EventV2.Service | SessionMaintenance.Service, unknown, never>

interface Probe {
  readonly maintenance: SessionMaintenance.Interface
  readonly db: Database.Interface["db"]
}

const consumer = (record: Probe[], provided: Layer.Layer<any, any, never>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const maintenance = yield* SessionMaintenance.Service
      const { db } = yield* Database.Service
      record.push({ maintenance, db })
    }),
  ).pipe(Layer.provide(provided)) as Layer.Layer<never, unknown, never>

const seed = (db: Database.Interface["db"], id: SessionV2.ID) =>
  db
    .insert(SessionTable)
    .values({ id, slug: id, directory: "/project", title: "test", version: "test" })
    .onConflictDoNothing()
    .run()
    .pipe(Effect.orDie)

const sessionRow = (db: Database.Interface["db"], id: SessionV2.ID) =>
  db.select().from(SessionTable).where(eq(SessionTable.id, id)).get().pipe(Effect.orDie)

const eventCount = (db: Database.Interface["db"], id: SessionV2.ID) =>
  db
    .select()
    .from(EventTable)
    .where(eq(EventTable.aggregate_id, id))
    .all()
    .pipe(
      Effect.orDie,
      Effect.map((rows) => rows.length),
    )

const withTwoConsumers = <A, E>(
  options: { readonly fresh: boolean },
  body: (a: Probe, b: Probe) => Effect.Effect<A, E, never>,
  label: string,
) => {
  const probes: Probe[] = []
  const built = graph()
  const both = Layer.merge(consumer(probes, built), consumer(probes, options.fresh ? Layer.fresh(built) : built))
  return runBounded(
    Effect.suspend(() => {
      expect(probes).toHaveLength(2)
      return body(probes[0]!, probes[1]!)
    }).pipe(Effect.scoped, Effect.provide(both)) as Effect.Effect<A, E, never>,
    { ms: 60_000, label },
  )
}

describe("SessionMaintenance — one layer object, one instance", () => {
  test("two consumers under one memo map get the SAME service object", async () => {
    await withTwoConsumers(
      { fresh: false },
      (a, b) =>
        Effect.sync(() => {
          expect(a.maintenance).toBe(b.maintenance)
          expect(a.db).toBe(b.db)
        }),
      "maintenance identity — shared",
    )
  }, 60_000)

  test("a WRITE through one consumer is visible through the other", async () => {
    await withTwoConsumers(
      { fresh: false },
      (a, b) =>
        Effect.gen(function* () {
          yield* seed(a.db, MAINTENANCE_SESSION)
          expect(yield* sessionRow(b.db, MAINTENANCE_SESSION)).toBeDefined()
          expect(yield* eventCount(b.db, MAINTENANCE_SESSION)).toBe(0)

          yield* a.maintenance.markChangesIncomplete(MAINTENANCE_SESSION)

          expect(yield* eventCount(b.db, MAINTENANCE_SESSION)).toBeGreaterThan(0)
        }),
      "maintenance identity — write visible",
    )
  }, 60_000)

  test("separate memo maps do NOT share — two instances, two databases (negative control)", async () => {
    await withTwoConsumers(
      { fresh: true },
      (a, b) =>
        Effect.gen(function* () {
          expect(a.maintenance).not.toBe(b.maintenance)
          expect(a.db).not.toBe(b.db)
          yield* seed(a.db, MAINTENANCE_SESSION)
          expect(yield* sessionRow(a.db, MAINTENANCE_SESSION)).toBeDefined()
          expect(yield* sessionRow(b.db, MAINTENANCE_SESSION)).toBeUndefined()
          yield* a.maintenance.markChangesIncomplete(MAINTENANCE_SESSION)
          expect(yield* eventCount(b.db, MAINTENANCE_SESSION)).toBe(0)
        }),
      "maintenance identity — control",
    )
  }, 60_000)
})
