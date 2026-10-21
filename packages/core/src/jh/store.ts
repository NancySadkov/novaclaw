export * as JhStore from "./store"


import { Effect } from "effect"
import { and, asc, desc, eq, gte, inArray, lt, or } from "drizzle-orm"
import type { Database } from "../database/database"
import { JhArtifactTable, JhLogTable, JhPlanTable } from "./sql"
import { Hash } from "../util/hash"
import type { JhArtifact } from "./artifact"
import type { JhBudget } from "./budget"
import type { JhEngine } from "./engine"
import type { JhLog } from "./log"
import type { JhStep } from "./step"
import type { JhTree } from "./tree"
import { JhController } from "./controller"
import { Log } from "@novaclaw/schema/log"

type Db = Database.Interface["db"]

export const DEFAULT_TTL_MS = 7 * 24 * 3600 * 1000

export const MAX_ARTIFACT_BYTES = 1024 * 1024

export const refusedArtifact = (input: { id: string; bytes: number; hash: string }): string =>
  `<artifact "${input.id}" NOT STORED: its body is ${input.bytes} bytes, over jh_artifact's ${MAX_ARTIFACT_BYTES}-byte cap. ` +
  `It was refused WHOLE — this text is a marker, not a shortened copy, and no part of the body was kept. ` +
  `sha256 of the refused body: ${input.hash}. Re-produce it if a later step needs its contents.>`

export const sessionPrefix = (sessionID: string) => `jh_${sessionID}_`

const prefixRange = (column: typeof JhPlanTable.id, prefix: string) =>
  and(
    gte(column, prefix),
    lt(column, prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)),
  )

const PURGE_CHUNK = 200

const deletePlans = (db: Db, ids: readonly string[]): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let i = 0; i < ids.length; i += PURGE_CHUNK) {
      const batch = ids.slice(i, i + PURGE_CHUNK)
      yield* db.delete(JhLogTable).where(inArray(JhLogTable.planID, batch)).run().pipe(Effect.orDie)
      yield* db.delete(JhArtifactTable).where(inArray(JhArtifactTable.planID, batch)).run().pipe(Effect.orDie)
      yield* db.delete(JhPlanTable).where(inArray(JhPlanTable.id, batch)).run().pipe(Effect.orDie)
    }
  })

interface SerializedState {
  readonly controller: ReturnType<typeof JhController.encode>
  readonly tree: { readonly root: string; readonly nodes: ReadonlyArray<readonly [string, JhTree.Node]> }
  readonly telemetry: ReadonlyArray<readonly [string, JhBudget.Telemetry]>
}

const serialize = (state: JhEngine.State): SerializedState => ({
  controller: JhController.encode(state.controller),
  tree: { root: state.tree.root, nodes: [...state.tree.nodes] },
  telemetry: [...state.telemetry],
})

export function save(
  db: Db,
  input: { id: string; goal: string; status: string; state: JhEngine.State; now: number },
): Effect.Effect<void> {
  return db
    .transaction((tx) =>
      Effect.gen(function* () {
        const state = serialize(input.state)
        yield* tx
          .insert(JhPlanTable)
          .values({
            id: input.id,
            goal: input.goal,
            status: input.status,
            state,
            timeCreated: input.now,
            timeUpdated: input.now,
          })
          .onConflictDoUpdate({
            target: JhPlanTable.id,
            set: { goal: input.goal, status: input.status, state, timeUpdated: input.now },
          })
          .run()
          .pipe(Effect.orDie)
        yield* tx.delete(JhArtifactTable).where(eq(JhArtifactTable.planID, input.id)).run().pipe(Effect.orDie)
        if (input.state.artifacts.length > 0) {
          const refused: Array<{ id: string; bytes: number }> = []
          const rows = input.state.artifacts.map((a) => {
            const bytes = Buffer.byteLength(a.content, "utf8")
            if (bytes <= MAX_ARTIFACT_BYTES)
              return { planID: input.id, artifactID: a.id, type: a.type, hash: a.hash, content: a.content }
            refused.push({ id: a.id, bytes })
            const content = refusedArtifact({ id: a.id, bytes, hash: a.hash })
            return { planID: input.id, artifactID: a.id, type: a.type, hash: Hash.sha256(content), content }
          })
          yield* tx.insert(JhArtifactTable).values(rows).run().pipe(Effect.orDie)
          if (refused.length > 0)
            yield* Log.event("storage.artifact.body.refused", {
              "storage.plan": input.id,
              "storage.cap": MAX_ARTIFACT_BYTES,
              "storage.refused": refused.length,
            })
        }
        if (input.state.log.length > 0) {
          yield* tx
            .insert(JhLogTable)
            .values(input.state.log.map((e) => ({ planID: input.id, seq: e.seq, entry: e })))
            .onConflictDoNothing()
            .run()
            .pipe(Effect.orDie)
        }
      }),
    )
    .pipe(Effect.orDie)
}

export function load(
  db: Db,
  id: string,
): Effect.Effect<{ goal: string; status: string; state: JhEngine.State } | undefined> {
  return db
    .transaction((tx) =>
      Effect.gen(function* () {
        const plan = yield* tx.select().from(JhPlanTable).where(eq(JhPlanTable.id, id)).get().pipe(Effect.orDie)
        if (!plan) return undefined
        const artifactRows = yield* tx
          .select()
          .from(JhArtifactTable)
          .where(eq(JhArtifactTable.planID, id))
          .all()
          .pipe(Effect.orDie)
        const logRows = yield* tx
          .select()
          .from(JhLogTable)
          .where(eq(JhLogTable.planID, id))
          .orderBy(asc(JhLogTable.seq))
          .all()
          .pipe(Effect.orDie)
        const s = plan.state as SerializedState
        const state: JhEngine.State = {
          controller: JhController.decode(s.controller),
          tree: { root: s.tree.root as JhStep.StepID, nodes: new Map(s.tree.nodes.map((n) => [n[0], n[1]])) },
          artifacts: artifactRows.map((r) => ({
            id: r.artifactID,
            type: r.type as JhArtifact.Stored["type"],
            hash: r.hash,
            content: r.content,
          })),
          log: logRows.map((r) => r.entry as JhLog.Sequenced),
          telemetry: new Map(s.telemetry.map((t) => [t[0], t[1]])),
        }
        return { goal: plan.goal, status: plan.status, state }
      }),
    )
    .pipe(Effect.orDie)
}

export function latest(
  db: Db,
  prefix: string,
): Effect.Effect<{ id: string; goal: string; status: string; state: JhEngine.State } | undefined> {
  return Effect.gen(function* () {
    const row = yield* db
      .select({ id: JhPlanTable.id })
      .from(JhPlanTable)
      .where(prefixRange(JhPlanTable.id, prefix))
      .orderBy(desc(JhPlanTable.timeUpdated), desc(JhPlanTable.id))
      .limit(1)
      .get()
      .pipe(Effect.orDie)
    if (!row) return undefined
    const plan = yield* load(db, row.id)
    return plan === undefined ? undefined : { id: row.id, ...plan }
  })
}

export function purgeExpired(db: Db, input: { now: number; ttlMs?: number }): Effect.Effect<number> {
  return Effect.gen(function* () {
    const cutoff = input.now - (input.ttlMs ?? DEFAULT_TTL_MS)
    const rows = yield* db
      .select({ id: JhPlanTable.id })
      .from(JhPlanTable)
      .where(lt(JhPlanTable.timeUpdated, cutoff))
      .all()
      .pipe(Effect.orDie)
    if (rows.length === 0) return 0
    yield* deletePlans(
      db,
      rows.map((r) => r.id),
    )
    return rows.length
  })
}

export function purgeSession(db: Db, sessionID: string): Effect.Effect<number> {
  return Effect.gen(function* () {
    const rows = yield* db
      .select({ id: JhPlanTable.id })
      .from(JhPlanTable)
      .where(or(prefixRange(JhPlanTable.id, sessionPrefix(sessionID)), eq(JhPlanTable.id, `jh_${sessionID}`)))
      .all()
      .pipe(Effect.orDie)
    if (rows.length === 0) return 0
    yield* deletePlans(
      db,
      rows.map((r) => r.id),
    )
    return rows.length
  })
}
