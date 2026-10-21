import { JhController } from "./controller"
import { describe, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { eq, sql } from "drizzle-orm"
import { Effect, Exit } from "effect"
import type { Database } from "../database/database"
import { DatabaseMigration } from "../database/migration"
import { migrations } from "../database/migration.gen"
import { Hash } from "../util/hash"
import { JhArtifactTable, JhLogTable, JhPlanTable } from "./sql"
import { JhArtifact } from "./artifact"
import { JhBudget } from "./budget"
import { JhBasicTools } from "./tools-basic"
import { JhEngine } from "./engine"
import { JhStore } from "./store"
import { JhTree } from "./tree"

const makeDb = EffectDrizzleSqlite.makeWithDefaults()
const withDb = <A>(fn: (db: Database.Interface["db"]) => Effect.Effect<A>): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* makeDb
      yield* DatabaseMigration.apply(db)
      return yield* fn(db)
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })), Effect.scoped),
  )

const withChainDb = <A>(
  fn: (db: Database.Interface["db"]) => Effect.Effect<A>,
  chain: typeof migrations = migrations,
): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* makeDb
      yield* DatabaseMigration.applyOnly(db, chain)
      return yield* fn(db)
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })), Effect.scoped),
  )

const sampleState = (): JhEngine.State => {
  let tree = JhTree.create({ goal: "root goal", size: "atomic", success: "ok" })
  tree = JhTree.setStatus(tree, JhTree.ROOT_ID, "committed")
  return {
    tree,
    artifacts: [{ id: "add.c", type: "file", hash: "deadbeef", content: "int add(){}" }],
    log: [
      { type: "task_started", goal: "root goal", seq: 0 },
      { type: "committed", step: "root", seq: 1 },
    ],
    controller: JhController.create(),
    telemetry: new Map([["root", { attempts: 2, verifierFails: 1, parseFails: 0 }]]),
  }
}

describe("JhStore", () => {
  test("a failed log write rolls back the plan, controller and artifact replacement together", async () => {
    await withDb((db) =>
      Effect.gen(function* () {
        const before = sampleState()
        yield* JhStore.save(db, { id: "atomic", goal: "before", status: "running", state: before, now: 1 })
        yield* db
          .run(
            sql`CREATE TEMP TRIGGER reject_checkpoint BEFORE INSERT ON jh_log WHEN NEW.seq = 2 BEGIN SELECT RAISE(ABORT, 'forced checkpoint failure'); END`,
          )
          .pipe(Effect.orDie)
        const controller = JhController.clone(before.controller)
        controller.gateChecks = 2
        const after: JhEngine.State = {
          ...before,
          controller,
          artifacts: [{ id: "new.c", type: "file", content: "new", hash: "new" }],
          log: [...before.log, { type: "task_done", seq: 2 }],
        }
        const failed = yield* Effect.exit(
          JhStore.save(db, { id: "atomic", goal: "after", status: "done", state: after, now: 2 }),
        )
        expect(Exit.isFailure(failed)).toBe(true)
        const loaded = yield* JhStore.load(db, "atomic")
        expect(loaded).toEqual({ goal: "before", status: "running", state: before })
      }),
    )
  })

  test("an old tree-only row cannot resume with a fresh controller", async () => {
    await withDb((db) =>
      Effect.gen(function* () {
        yield* JhStore.save(db, { id: "invalid", goal: "goal", status: "running", state: sampleState(), now: 1 })
        yield* db
          .update(JhPlanTable)
          .set({ state: { tree: {}, telemetry: [] } })
          .where(eq(JhPlanTable.id, "invalid"))
          .run()
          .pipe(Effect.orDie)
        expect(Exit.isFailure(yield* Effect.exit(JhStore.load(db, "invalid")))).toBe(true)
      }),
    )
  })

  test("save → load round-trips the State exactly", async () => {
    const loaded = await withDb((db) =>
      Effect.gen(function* () {
        const state = sampleState()
        yield* JhStore.save(db, { id: "p1", goal: "root goal", status: "done", state, now: 100 })
        return yield* JhStore.load(db, "p1")
      }),
    )
    expect(loaded).toBeDefined()
    expect(loaded!.goal).toBe("root goal")
    expect(loaded!.status).toBe("done")
    const original = sampleState()
    expect(loaded!.state.tree.nodes).toEqual(original.tree.nodes)
    expect(loaded!.state.artifacts).toEqual(original.artifacts)
    expect(loaded!.state.log).toEqual(original.log)
    expect(loaded!.state.telemetry).toEqual(original.telemetry)
  })

  test("save twice appends new log rows, replaces artifacts", async () => {
    const loaded = await withDb((db) =>
      Effect.gen(function* () {
        const s1 = sampleState()
        yield* JhStore.save(db, { id: "p2", goal: "g", status: "running", state: s1, now: 1 })
        const s2: JhEngine.State = {
          ...s1,
          log: [...s1.log, { type: "task_done", seq: 2 }],
          artifacts: [{ id: "add.c", type: "file", hash: "newhash", content: "changed" }],
        }
        yield* JhStore.save(db, { id: "p2", goal: "g", status: "done", state: s2, now: 2 })
        return yield* JhStore.load(db, "p2")
      }),
    )
    expect(loaded!.state.log.length).toBe(3)
    expect(loaded!.state.artifacts).toEqual([{ id: "add.c", type: "file", hash: "newhash", content: "changed" }])
    expect(loaded!.status).toBe("done")
  })

  test("load unknown id → undefined; each saved plan keeps its own status", async () => {
    const result = await withDb((db) =>
      Effect.gen(function* () {
        const missing = yield* JhStore.load(db, "nope")
        yield* JhStore.save(db, { id: "a", goal: "ga", status: "running", state: sampleState(), now: 1 })
        yield* JhStore.save(db, { id: "b", goal: "gb", status: "blocked", state: sampleState(), now: 2 })
        return { missing, a: yield* JhStore.load(db, "a"), b: yield* JhStore.load(db, "b") }
      }),
    )
    expect(result.missing).toBeUndefined()
    expect(result.a!.status).toBe("running")
    expect(result.b!.status).toBe("blocked")
  })

  const taskState = (tag: string): JhEngine.State => ({
    ...sampleState(),
    artifacts: [{ id: `${tag}.c`, type: "file", hash: `hash-${tag}`, content: `/* ${tag} */` }],
    log: [
      { type: "task_started", goal: `goal ${tag}`, seq: 0 },
      { type: "committed", step: "root", seq: 1 },
    ],
  })

  test("two tasks in ONE session keep separate log rows and separate artifacts", async () => {
    const loaded = await withDb((db) =>
      Effect.gen(function* () {
        yield* JhStore.save(db, {
          id: "jh_ses_1_msg_a",
          goal: "goal a",
          status: "running",
          state: taskState("a"),
          now: 1,
        })
        yield* JhStore.save(db, {
          id: "jh_ses_1_msg_b",
          goal: "goal b",
          status: "running",
          state: taskState("b"),
          now: 2,
        })
        return {
          a: yield* JhStore.load(db, "jh_ses_1_msg_a"),
          b: yield* JhStore.load(db, "jh_ses_1_msg_b"),
        }
      }),
    )
    expect(loaded.a!.goal).toBe("goal a")
    expect(loaded.b!.goal).toBe("goal b")
    expect(loaded.a!.state.log).toEqual(taskState("a").log)
    expect(loaded.b!.state.log).toEqual(taskState("b").log)
    expect(loaded.a!.state.artifacts).toEqual(taskState("a").artifacts)
    expect(loaded.b!.state.artifacts).toEqual(taskState("b").artifacts)
  })

  test("NEGATIVE CONTROL: the old session-scoped key destroys the first task", async () => {
    const loaded = await withDb((db) =>
      Effect.gen(function* () {
        yield* JhStore.save(db, { id: "jh_ses_1", goal: "goal a", status: "running", state: taskState("a"), now: 1 })
        yield* JhStore.save(db, { id: "jh_ses_1", goal: "goal b", status: "running", state: taskState("b"), now: 2 })
        return yield* JhStore.load(db, "jh_ses_1")
      }),
    )
    expect(loaded!.goal).toBe("goal b")
    expect(loaded!.state.log).toEqual(taskState("a").log)
    expect(loaded!.state.artifacts).toEqual(taskState("b").artifacts)
  })

  test("latest() finds the session's newest plan, ignoring other sessions and legacy rows", async () => {
    const found = await withDb((db) =>
      Effect.gen(function* () {
        yield* JhStore.save(db, {
          id: "jh_ses_1_msg_a",
          goal: "goal a",
          status: "done",
          state: taskState("a"),
          now: 10,
        })
        yield* JhStore.save(db, {
          id: "jh_ses_1_msg_b",
          goal: "goal b",
          status: "running",
          state: taskState("b"),
          now: 20,
        })
        yield* JhStore.save(db, {
          id: "jh_ses_2_msg_c",
          goal: "other chat",
          status: "running",
          state: taskState("c"),
          now: 30,
        })
        yield* JhStore.save(db, { id: "jh_ses_1", goal: "orphan", status: "running", state: taskState("d"), now: 40 })
        return {
          one: yield* JhStore.latest(db, "jh_ses_1_"),
          two: yield* JhStore.latest(db, "jh_ses_2_"),
          none: yield* JhStore.latest(db, "jh_ses_3_"),
        }
      }),
    )
    expect(found.one!.id).toBe("jh_ses_1_msg_b")
    expect(found.one!.goal).toBe("goal b")
    expect(found.one!.state.artifacts).toEqual(taskState("b").artifacts)
    expect(found.two!.id).toBe("jh_ses_2_msg_c")
    expect(found.none).toBeUndefined()
  })

  test("runner/strict-drain.ts keys the Strict plan per TASK, not per session", () => {
    const source = fs.readFileSync(path.join(import.meta.dir, "..", "session", "runner", "strict-drain.ts"), "utf8")
    expect(source).toContain("`jh_${sessionID}_${taskKey}`")
    expect(source).not.toContain("`jh_${sessionID}`")
    expect(JhStore.sessionPrefix("ses_1")).toBe("jh_ses_1_")
  })

  const planRowCounts = (db: Database.Interface["db"], planID: string) =>
    Effect.gen(function* () {
      const logs = yield* db.select().from(JhLogTable).where(eq(JhLogTable.planID, planID)).all().pipe(Effect.orDie)
      const artifacts = yield* db
        .select()
        .from(JhArtifactTable)
        .where(eq(JhArtifactTable.planID, planID))
        .all()
        .pipe(Effect.orDie)
      return { logs: logs.length, artifacts: artifacts.length }
    })

  test("purgeExpired drops stale plans WITH their log and artifact rows, and keeps fresh ones", async () => {
    const result = await withDb((db) =>
      Effect.gen(function* () {
        yield* JhStore.save(db, { id: "old", goal: "g", status: "done", state: taskState("o"), now: 1_000 })
        yield* JhStore.save(db, { id: "fresh", goal: "g", status: "running", state: taskState("f"), now: 9_000 })
        const before = yield* planRowCounts(db, "old")
        const purged = yield* JhStore.purgeExpired(db, { now: 10_000, ttlMs: 5_000 })
        return {
          purged,
          before,
          after: yield* planRowCounts(db, "old"),
          old: yield* JhStore.load(db, "old"),
          fresh: yield* JhStore.load(db, "fresh"),
        }
      }),
    )
    expect(result.before).toEqual({ logs: 2, artifacts: 1 })
    expect(result.purged).toBe(1)
    expect(result.old).toBeUndefined()
    expect(result.after).toEqual({ logs: 0, artifacts: 0 })
    expect(result.fresh!.state.artifacts).toEqual(taskState("f").artifacts)
  })

  test("NEGATIVE CONTROL: inside the TTL purgeExpired deletes nothing", async () => {
    const result = await withDb((db) =>
      Effect.gen(function* () {
        yield* JhStore.save(db, { id: "p", goal: "g", status: "running", state: taskState("p"), now: 9_000 })
        const purged = yield* JhStore.purgeExpired(db, { now: 10_000, ttlMs: 5_000 })
        return { purged, plan: yield* JhStore.load(db, "p"), rows: yield* planRowCounts(db, "p") }
      }),
    )
    expect(result.purged).toBe(0)
    expect(result.plan).toBeDefined()
    expect(result.rows).toEqual({ logs: 2, artifacts: 1 })
  })

  test("purgeSession is the missing session.deleted cascade: this chat's plans only", async () => {
    const result = await withDb((db) =>
      Effect.gen(function* () {
        yield* JhStore.save(db, { id: "jh_ses_1_msg_a", goal: "a", status: "done", state: taskState("a"), now: 1 })
        yield* JhStore.save(db, { id: "jh_ses_1_msg_b", goal: "b", status: "running", state: taskState("b"), now: 2 })
        yield* JhStore.save(db, { id: "jh_ses_1", goal: "legacy", status: "running", state: taskState("l"), now: 3 })
        yield* JhStore.save(db, { id: "jh_ses_2_msg_c", goal: "c", status: "running", state: taskState("c"), now: 4 })
        const purged = yield* JhStore.purgeSession(db, "ses_1")
        return {
          purged,
          a: yield* JhStore.load(db, "jh_ses_1_msg_a"),
          legacy: yield* JhStore.load(db, "jh_ses_1"),
          other: yield* JhStore.load(db, "jh_ses_2_msg_c"),
          aRows: yield* planRowCounts(db, "jh_ses_1_msg_a"),
          otherRows: yield* planRowCounts(db, "jh_ses_2_msg_c"),
        }
      }),
    )
    expect(result.purged).toBe(3)
    expect(result.a).toBeUndefined()
    expect(result.legacy).toBeUndefined()
    expect(result.aRows).toEqual({ logs: 0, artifacts: 0 })
    expect(result.other).toBeDefined()
    expect(result.otherRows).toEqual({ logs: 2, artifacts: 1 })
  })

  test("purgeSession does NOT take a session whose id is a prefix of another", async () => {
    const result = await withDb((db) =>
      Effect.gen(function* () {
        yield* JhStore.save(db, { id: "jh_ses_1_msg_a", goal: "a", status: "done", state: taskState("a"), now: 1 })
        yield* JhStore.save(db, { id: "jh_ses_10_msg_a", goal: "b", status: "done", state: taskState("b"), now: 2 })
        const purged = yield* JhStore.purgeSession(db, "ses_1")
        return { purged, neighbour: yield* JhStore.load(db, "jh_ses_10_msg_a") }
      }),
    )
    expect(result.purged).toBe(1)
    expect(result.neighbour).toBeDefined()
  })

  test("runner/strict-drain.ts purges on the way into a Strict drain", () => {
    const source = fs.readFileSync(path.join(import.meta.dir, "..", "session", "runner", "strict-drain.ts"), "utf8")
    expect(source).toContain("JhStore.purgeExpired(db,")
    const store = fs.readFileSync(path.join(import.meta.dir, "store.ts"), "utf8")
    const from = store.indexOf("export function latest(")
    const to = store.indexOf("export function purgeExpired(")
    expect(from).toBeGreaterThan(0)
    expect(to).toBeGreaterThan(from)
    expect(store.slice(from, to)).not.toContain("delete")
  })

  const RETENTION_INDEX_MIGRATION = "20260728181001_add_jh_plan_time_updated_index"
  const planFor = (db: Database.Interface["db"]) =>
    db
      // The literal `purgeExpired` builds: one column projected, one range predicate.
      .all<{ detail: string }>(sql`EXPLAIN QUERY PLAN SELECT id FROM jh_plan WHERE time_updated < 5`)
      .pipe(
        Effect.orDie,
        Effect.map((rows) => rows.map((r) => r.detail).join(" | ")),
      )

  test("purgeExpired's predicate reads the covering index, on a database built by the MIGRATION CHAIN", async () => {
    const result = await withChainDb((db) =>
      Effect.gen(function* () {
        const indexes = yield* db
          .all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'jh_plan'`)
          .pipe(Effect.orDie)
        return { indexes: indexes.map((i) => i.name), plan: yield* planFor(db) }
      }),
    )
    expect(result.indexes).toContain("jh_plan_time_updated_id_idx")
    expect(result.plan).toContain("COVERING INDEX jh_plan_time_updated_id_idx")

    const without = await withChainDb(
      planFor,
      migrations.filter((m) => m.id !== RETENTION_INDEX_MIGRATION),
    )
    expect(without).toContain("SCAN")
    expect(without).not.toContain("jh_plan_time_updated_id_idx")
  })

  test("…and on a FRESH database built by schema.gen.ts", async () => {
    const plan = await withDb(planFor)
    expect(plan).toContain("COVERING INDEX jh_plan_time_updated_id_idx")
  })

  const artifactOf = (id: string, content: string): JhArtifact.Stored =>
    JhArtifact.memory().put({ id, type: "file" }, content)

  const savedArtifacts = (id: string, artifacts: ReadonlyArray<JhArtifact.Stored>) =>
    withDb((db) =>
      Effect.gen(function* () {
        yield* JhStore.save(db, { id, goal: "g", status: "running", state: { ...sampleState(), artifacts }, now: 1 })
        const loaded = yield* JhStore.load(db, id)
        return { artifacts: loaded!.state.artifacts, log: loaded!.state.log }
      }),
    )

  test("an over-cap artifact body is REFUSED WHOLE and the row says so where the body would be", async () => {
    const huge = artifactOf("huge.c", "x".repeat(JhStore.MAX_ARTIFACT_BYTES + 1))
    const small = artifactOf("small.c", "int main(){}")
    const result = await savedArtifacts("cap", [huge, small])

    const stored = result.artifacts.find((a) => a.id === "huge.c")!
    expect(stored.content).toBe(
      JhStore.refusedArtifact({ id: "huge.c", bytes: JhStore.MAX_ARTIFACT_BYTES + 1, hash: huge.hash }),
    )
    expect(stored.content).not.toContain("xxxxxxxxxx")
    expect(Buffer.byteLength(stored.content, "utf8")).toBeLessThan(1_000)
    expect(stored.hash).toBe(Hash.sha256(stored.content))
    expect(stored.hash).not.toBe(huge.hash)
    expect(stored.content).toContain(huge.hash)
    expect(stored.type).toBe("file")
    expect(result.artifacts.find((a) => a.id === "small.c")).toEqual(small)
    expect(result.log).toEqual(sampleState().log)
  })

  test("NEGATIVE CONTROL: a body of exactly MAX_ARTIFACT_BYTES round-trips byte-identical", async () => {
    const atCap = artifactOf("at-cap.c", "x".repeat(JhStore.MAX_ARTIFACT_BYTES))
    const result = await savedArtifacts("at-cap", [atCap])
    expect(result.artifacts).toEqual([atCap])
    expect(Buffer.byteLength(result.artifacts[0]!.content, "utf8")).toBe(JhStore.MAX_ARTIFACT_BYTES)
  })

  test("the cap counts UTF-8 BYTES, not JS characters", async () => {
    const twoByte = artifactOf("accents.txt", "é".repeat(JhStore.MAX_ARTIFACT_BYTES / 2 + 1))
    expect(twoByte.content.length).toBeLessThanOrEqual(JhStore.MAX_ARTIFACT_BYTES)
    expect(Buffer.byteLength(twoByte.content, "utf8")).toBeGreaterThan(JhStore.MAX_ARTIFACT_BYTES)
    const result = await savedArtifacts("utf8", [twoByte])
    expect(result.artifacts[0]!.content).toContain("NOT STORED")
  })

  test("resume through the DB completes with the same combined log (jh.md §6b)", async () => {
    const replies = () => [
      JSON.stringify({
        goal: "root",
        size: "needs_decomposition",
        success: "ok",
        substeps: [leaf("a", "a1"), leaf("b", "b1")],
      }),
      JSON.stringify(leaf("a", "a1")),
      JSON.stringify(leaf("b", "b1")),
    ]
    const obs = () => [okObs("a1"), okObs("b1")]

    const full = await Effect.runPromise(JhEngine.runTask(mkDeps(replies(), obs()), { goal: "the task" }))
    const fullTypes = full.state.log.map((e) => e.type)

    const combined = await withDb((db) =>
      Effect.gen(function* () {
        let first: JhEngine.State | undefined
        yield* JhEngine.runTask(
          mkDeps(replies(), obs(), (s) =>
            Effect.gen(function* () {
              if (!first) {
                first = s
                yield* JhStore.save(db, { id: "run", goal: "the task", status: "running", state: s, now: 1 })
              }
            }),
          ),
          { goal: "the task" },
        )
        const reloaded = yield* JhStore.load(db, "run")
        const resumed = yield* JhEngine.runTask(
          mkDeps(
            [JSON.stringify(leaf("b", "b1"))],
            [okObs("b1")],
            undefined,
            JhArtifact.memory(reloaded!.state.artifacts),
          ),
          { goal: "the task" },
          reloaded!.state,
        )
        return resumed.state.log.map((e) => e.type)
      }),
    )
    expect(combined).toEqual(fullTypes)
  })
})

const leaf = (goal: string, produce: string) => ({
  goal,
  size: "atomic",
  tool: "note",
  args: { text: "x" },
  success: "ok",
  check: { type: "artifact_present" },
  produces: [{ id: produce, type: "note" }],
})
const okObs = (id: string): JhBasicTools.Observation => ({ ok: true, output: "o", artifacts: new Map([[id, "x"]]) })
function mkDeps(
  replies: string[],
  observations: JhBasicTools.Observation[],
  checkpoint?: (s: JhEngine.State) => Effect.Effect<void>,
  artifacts = JhArtifact.memory(),
): JhEngine.Deps {
  const rq = [...replies]
  const oq = [...observations]
  const next = () => {
    const r = rq.shift()
    return r === undefined ? Effect.fail({ message: "no reply" }) : Effect.succeed(r)
  }
  return {
    introspect: next,
    executor: { run: () => Effect.succeed(oq.shift() ?? { ok: false, output: "none", artifacts: new Map() }) },
    runner: { run: () => Effect.succeed({ exitCode: 0, output: "", timedOut: false }) },
    artifacts,
    fileExists: () => false,
    cwd: ".",
    toolNames: JhBasicTools.TOOL_NAMES,
    limits: { maxDepth: 4, maxTotalSteps: 64 },
    trigger: JhBudget.DEFAULT_TRIGGER,
    checkpoint,
  }
}
