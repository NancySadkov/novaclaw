import { and, asc, desc, eq, inArray } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import { type Pipeline, definitionOf, fromPersisted } from "./pipeline"
import { TrainPipelineTable, TrainPlanTable, TrainRunTable } from "./train.sql"

export interface Identity {
  readonly name: string
  readonly operatorName: string
}

export type Db = Database.Interface["db"]

export const LOG_LIMIT = 64_000

export type Kind = "priming" | "nightly" | "continue" | "restore" | "bake" | "test" | "import"
export type State = "queued" | "running" | "succeeded" | "failed" | "cancelled"

export const MAX_ATTEMPTS = 4

export interface Plan {
  readonly agent: string
  readonly model: string
  readonly sleepAt?: string
  readonly enabled: boolean
  readonly adapter?: string
  readonly servedModel?: string
  readonly lastSleepDay?: string
  readonly hold?: boolean
  readonly candidate?: string
  readonly selfAccess?: boolean
  readonly baked?: string
  readonly genomeFile?: string
  readonly genomeHash?: string
}

export interface Run {
  readonly id: string
  readonly agent: string
  readonly model: string
  readonly kind: Kind
  readonly state: State
  readonly step?: string
  readonly progress?: number
  readonly loss?: number
  readonly validationLoss?: number
  readonly epochs?: number
  readonly continues?: string
  readonly message?: string
  readonly epoch?: string
  readonly examples?: number
  readonly adapter?: string
  readonly adapterRemoved?: true
  readonly previousAdapter?: string
  readonly log: string
  readonly testTarget?: string
  readonly benchmark?: string
  readonly score?: number
  readonly scoreOf?: number
  readonly cancelRequested: boolean
  readonly attempt: number
  readonly started: number
  readonly finished?: number
}

const optional = <K extends string, V>(key: K, value: V | null | undefined): { [P in K]?: V } =>
  (value === null || value === undefined ? {} : { [key]: value }) as { [P in K]?: V }

export interface Health {
  readonly checked: number
  readonly alive: boolean
  readonly detail: string
}

export interface Stored {
  readonly pipeline: Pipeline
  readonly health?: Health
}

const storedOf = (row: typeof TrainPipelineTable.$inferSelect): Stored | undefined => {
  const parsed = fromPersisted(row.model, JSON.parse(row.definition))
  if (!parsed.ok) return undefined
  return {
    pipeline: parsed.pipeline,
    ...(row.checked === null ? {} : { health: { checked: row.checked, alive: row.alive === true, detail: row.check_detail ?? "" } }),
  }
}

export const stored = (db: Db): Effect.Effect<readonly Stored[]> =>
  db
    .select()
    .from(TrainPipelineTable)
    .all()
    .pipe(
      Effect.map((rows) => rows.flatMap((row) => storedOf(row) ?? [])),
      Effect.orDie,
    )

export const pipelines = (db: Db): Effect.Effect<readonly Pipeline[]> => stored(db).pipe(Effect.map((all) => all.map((item) => item.pipeline)))

export const pipeline = (db: Db, model: string): Effect.Effect<Pipeline | undefined> =>
  pipelines(db).pipe(Effect.map((all) => all.find((item) => item.model === model)))

export const savePipeline = (db: Db, value: Pipeline, now: number): Effect.Effect<void> => {
  const definition = JSON.stringify(definitionOf(value))
  return db
    .insert(TrainPipelineTable)
    .values({ model: value.model, definition, updated: now })
    .onConflictDoUpdate({ target: TrainPipelineTable.model, set: { definition, updated: now } })
    .run()
    .pipe(Effect.asVoid, Effect.orDie)
}

export const saveHealth = (db: Db, model: string, health: Health): Effect.Effect<void> =>
  db
    .update(TrainPipelineTable)
    .set({ checked: health.checked, alive: health.alive, check_detail: health.detail })
    .where(eq(TrainPipelineTable.model, model))
    .run()
    .pipe(Effect.asVoid, Effect.orDie)

export const removePipeline = (db: Db, model: string): Effect.Effect<boolean> =>
  db
    .delete(TrainPipelineTable)
    .where(eq(TrainPipelineTable.model, model))
    .run()
    .pipe(
      Effect.map((result) => (result as { changes?: number }).changes !== 0),
      Effect.orDie,
    )

const planOf = (row: typeof TrainPlanTable.$inferSelect): Plan => ({
  agent: row.agent,
  model: row.model,
  enabled: row.enabled,
  ...optional("sleepAt", row.sleep_at),
  ...optional("adapter", row.adapter),
  ...optional("servedModel", row.served_model),
  ...optional("lastSleepDay", row.last_sleep_day),
  ...(row.hold ? { hold: true } : {}),
  ...optional("candidate", row.candidate),
  ...(row.self_access ? {} : { selfAccess: false }),
  ...optional("baked", row.baked),
  ...optional("genomeFile", row.genome_file),
  ...optional("genomeHash", row.genome_hash),
})

export const plans = (db: Db): Effect.Effect<readonly Plan[]> =>
  db
    .select()
    .from(TrainPlanTable)
    .all()
    .pipe(
      Effect.map((rows) => rows.map(planOf)),
      Effect.orDie,
    )

export const plan = (db: Db, agent: string): Effect.Effect<Plan | undefined> =>
  db
    .select()
    .from(TrainPlanTable)
    .where(eq(TrainPlanTable.agent, agent))
    .get()
    .pipe(
      Effect.map((row) => (row === undefined ? undefined : planOf(row))),
      Effect.orDie,
    )

export const savePlan = (db: Db, value: Plan, now: number): Effect.Effect<void> => {
  const row = {
    agent: value.agent,
    model: value.model,
    sleep_at: value.sleepAt ?? null,
    enabled: value.enabled,
    adapter: value.adapter ?? null,
    served_model: value.servedModel ?? null,
    last_sleep_day: value.lastSleepDay ?? null,
    hold: value.hold === true,
    candidate: value.candidate ?? null,
    self_access: value.selfAccess !== false,
    baked: value.baked ?? null,
    genome_file: value.genomeFile ?? null,
    genome_hash: value.genomeHash ?? null,
    updated: now,
  }
  return db
    .insert(TrainPlanTable)
    .values(row)
    .onConflictDoUpdate({ target: TrainPlanTable.agent, set: row })
    .run()
    .pipe(Effect.asVoid, Effect.orDie)
}

export const planFor = (db: Db, agent: string, model: string | undefined, now: number): Effect.Effect<Plan | undefined> =>
  Effect.gen(function* () {
    const current = yield* plan(db, agent)
    if (current !== undefined) return current
    const trainable = (yield* pipelines(db)).map((each) => each.model)
    const chosen = model !== undefined && trainable.includes(model) ? model : trainable[0]
    if (chosen === undefined) return undefined
    const fresh: Plan = { agent, model: chosen, enabled: true }
    yield* savePlan(db, fresh, now)
    return fresh
  })

export const removePlan = (db: Db, agent: string): Effect.Effect<void> =>
  db.delete(TrainPlanTable).where(eq(TrainPlanTable.agent, agent)).run().pipe(Effect.asVoid, Effect.orDie)

const runOf = (row: typeof TrainRunTable.$inferSelect): Run => ({
  id: row.id,
  agent: row.agent,
  model: row.model,
  kind: row.kind as Kind,
  state: row.state as State,
  log: row.log,
  cancelRequested: row.cancel_requested,
  attempt: row.attempt,
  started: row.started,
  ...optional("step", row.step),
  ...optional("progress", row.progress),
  ...optional("loss", row.loss),
  ...optional("validationLoss", row.validation_loss),
  ...optional("epochs", row.epochs),
  ...optional("continues", row.continues),
  ...optional("message", row.message),
  ...optional("epoch", row.epoch),
  ...optional("examples", row.examples),
  ...optional("adapter", row.adapter),
  ...(row.adapter_removed ? { adapterRemoved: true as const } : {}),
  ...optional("previousAdapter", row.previous_adapter),
  ...optional("finished", row.finished),
  ...optional("testTarget", row.test_target),
  ...optional("benchmark", row.benchmark),
  ...optional("score", row.score),
  ...optional("scoreOf", row.score_of),
})

export const runs = (db: Db, agent?: string, limit = 20): Effect.Effect<readonly Run[]> =>
  db
    .select()
    .from(TrainRunTable)
    .where(agent === undefined ? undefined : eq(TrainRunTable.agent, agent))
    .orderBy(desc(TrainRunTable.started))
    .limit(limit)
    .all()
    .pipe(
      Effect.map((rows) => rows.map(runOf)),
      Effect.orDie,
    )

export const run = (db: Db, id: string): Effect.Effect<Run | undefined> =>
  db
    .select()
    .from(TrainRunTable)
    .where(eq(TrainRunTable.id, id))
    .get()
    .pipe(
      Effect.map((row) => (row === undefined ? undefined : runOf(row))),
      Effect.orDie,
    )

export const active = (db: Db): Effect.Effect<Run | undefined> =>
  db
    .select()
    .from(TrainRunTable)
    .where(eq(TrainRunTable.state, "running"))
    .get()
    .pipe(
      Effect.map((row) => (row === undefined ? undefined : runOf(row))),
      Effect.orDie,
    )

export const queued = (db: Db): Effect.Effect<readonly Run[]> =>
  db
    .select()
    .from(TrainRunTable)
    .where(eq(TrainRunTable.state, "queued"))
    .orderBy(asc(TrainRunTable.started))
    .all()
    .pipe(
      Effect.map((rows) => rows.map(runOf)),
      Effect.orDie,
    )

export const open = (db: Db, agent: string): Effect.Effect<Run | undefined> =>
  db
    .select()
    .from(TrainRunTable)
    .where(and(eq(TrainRunTable.agent, agent), inArray(TrainRunTable.state, ["queued", "running"])))
    .get()
    .pipe(
      Effect.map((row) => (row === undefined ? undefined : runOf(row))),
      Effect.orDie,
    )

export const requestCancel = (db: Db, id: string, now: number): Effect.Effect<"cancelled" | "requested" | "none"> =>
  Effect.gen(function* () {
    const current = yield* run(db, id)
    if (current === undefined) return "none" as const
    if (current.state === "queued") {
      yield* update(db, id, { state: "cancelled", message: "cancelled before it started", finished: now })
      return "cancelled" as const
    }
    if (current.state !== "running") return "none" as const
    yield* db.update(TrainRunTable).set({ cancel_requested: true }).where(eq(TrainRunTable.id, id)).run().pipe(Effect.orDie)
    return "requested" as const
  })

export const succeeded = (db: Db, agent: string): Effect.Effect<readonly Run[]> =>
  db
    .select()
    .from(TrainRunTable)
    .where(and(eq(TrainRunTable.agent, agent), eq(TrainRunTable.state, "succeeded")))
    .orderBy(desc(TrainRunTable.started))
    .all()
    .pipe(
      Effect.map((rows) => rows.map(runOf)),
      Effect.orDie,
    )

export const carriesAdapter = (kind: Kind): boolean => kind === "priming" || kind === "nightly" || kind === "continue" || kind === "import"

export interface Adapter {
  readonly name: string
  readonly run: string
  readonly trained: number
}

export const adapters = (db: Db, agent: string): Effect.Effect<readonly Adapter[]> =>
  succeeded(db, agent).pipe(
    Effect.map((done) => {
      const seen = new Set<string>()
      return done.flatMap((run): Adapter[] => {
        if (!carriesAdapter(run.kind) || run.adapter === undefined || run.adapterRemoved || seen.has(run.adapter)) return []
        seen.add(run.adapter)
        return [{ name: run.adapter, run: run.id, trained: run.finished ?? run.started }]
      })
    }),
  )

export const owners = (db: Db, names: readonly string[]): Effect.Effect<ReadonlyMap<string, string>> =>
  names.length === 0
    ? Effect.succeed(new Map())
    : db
        .select({ adapter: TrainRunTable.adapter, agent: TrainRunTable.agent })
        .from(TrainRunTable)
        .where(and(inArray(TrainRunTable.adapter, [...names]), eq(TrainRunTable.state, "succeeded")))
        .all()
        .pipe(
          Effect.map((rows) => new Map(rows.flatMap((row) => (row.adapter === null ? [] : [[row.adapter, row.agent] as const])))),
          Effect.orDie,
        )

export const forgetAdapter = (db: Db, name: string): Effect.Effect<void> =>
  db.update(TrainRunTable).set({ adapter_removed: true }).where(eq(TrainRunTable.adapter, name)).run().pipe(Effect.asVoid, Effect.orDie)

export const enqueue = (
  db: Db,
  value: Pick<Run, "id" | "agent" | "model" | "kind" | "started"> & {
    readonly previousAdapter?: string
    readonly adapter?: string
    readonly attempt?: number
    readonly epochs?: number
    readonly continues?: string
    readonly testTarget?: string
  },
): Effect.Effect<Run> =>
  db
    .insert(TrainRunTable)
    .values({
      id: value.id,
      agent: value.agent,
      model: value.model,
      kind: value.kind,
      state: "queued",
      progress: 0,
      previous_adapter: value.previousAdapter ?? null,
      adapter: value.adapter ?? null,
      epochs: value.epochs ?? null,
      continues: value.continues ?? null,
      test_target: value.testTarget ?? null,
      attempt: value.attempt ?? 1,
      log: "",
      started: value.started,
    })
    .returning()
    .get()
    .pipe(
      Effect.map((row) => runOf(row!)),
      Effect.orDie,
    )

export const recordLoaded = (
  db: Db,
  value: Pick<Run, "id" | "agent" | "model" | "started" | "message"> & {
    readonly adapter: string
    readonly previousAdapter?: string
    readonly epoch?: string
    readonly loss?: number
    readonly validationLoss?: number
    readonly epochs?: number
    readonly examples?: number
    readonly log: string
  },
): Effect.Effect<Run> =>
  db
    .insert(TrainRunTable)
    .values({
      id: value.id,
      agent: value.agent,
      model: value.model,
      kind: "import",
      state: "succeeded",
      step: "done",
      progress: 1,
      adapter: value.adapter,
      previous_adapter: value.previousAdapter ?? null,
      epoch: value.epoch ?? null,
      loss: value.loss ?? null,
      validation_loss: value.validationLoss ?? null,
      epochs: value.epochs ?? null,
      examples: value.examples ?? null,
      message: value.message ?? null,
      log: value.log,
      attempt: 1,
      started: value.started,
      finished: value.started,
    })
    .returning()
    .get()
    .pipe(
      Effect.map((row) => runOf(row!)),
      Effect.orDie,
    )

export interface Change {
  readonly state?: State
  readonly step?: string
  readonly progress?: number
  readonly loss?: number
  readonly validationLoss?: number
  readonly epochs?: number
  readonly message?: string
  readonly epoch?: string
  readonly examples?: number
  readonly adapter?: string
  readonly previousAdapter?: string
  readonly finished?: number
  readonly benchmark?: string
  readonly score?: number
  readonly scoreOf?: number
}

export const update = (db: Db, id: string, change: Change): Effect.Effect<void> =>
  db
    .update(TrainRunTable)
    .set({
      ...(change.state === undefined ? {} : { state: change.state }),
      ...(change.step === undefined ? {} : { step: change.step }),
      ...(change.progress === undefined ? {} : { progress: change.progress }),
      ...(change.loss === undefined ? {} : { loss: change.loss }),
      ...(change.validationLoss === undefined ? {} : { validation_loss: change.validationLoss }),
      ...(change.epochs === undefined ? {} : { epochs: change.epochs }),
      ...(change.message === undefined ? {} : { message: change.message }),
      ...(change.epoch === undefined ? {} : { epoch: change.epoch }),
      ...(change.examples === undefined ? {} : { examples: change.examples }),
      ...(change.adapter === undefined ? {} : { adapter: change.adapter }),
      ...(change.previousAdapter === undefined ? {} : { previous_adapter: change.previousAdapter }),
      ...(change.finished === undefined ? {} : { finished: change.finished }),
      ...(change.benchmark === undefined ? {} : { benchmark: change.benchmark }),
      ...(change.score === undefined ? {} : { score: change.score }),
      ...(change.scoreOf === undefined ? {} : { score_of: change.scoreOf }),
    })
    .where(eq(TrainRunTable.id, id))
    .run()
    .pipe(Effect.asVoid, Effect.orDie)

export const appendLog = (db: Db, id: string, text: string): Effect.Effect<void> =>
  run(db, id).pipe(
    Effect.flatMap((current) => {
      if (current === undefined) return Effect.void
      const joined = current.log + text
      const log = joined.length > LOG_LIMIT ? joined.slice(joined.length - LOG_LIMIT) : joined
      return db.update(TrainRunTable).set({ log }).where(eq(TrainRunTable.id, id)).run().pipe(Effect.asVoid, Effect.orDie)
    }),
  )

export const resumeInterrupted = (db: Db, now: number): Effect.Effect<readonly Run[]> =>
  Effect.gen(function* () {
    const interrupted = yield* db
      .select()
      .from(TrainRunTable)
      .where(eq(TrainRunTable.state, "running"))
      .all()
      .pipe(
        Effect.map((rows) => rows.map(runOf)),
        Effect.orDie,
      )
    for (const stopped of interrupted) {
      if (stopped.attempt >= MAX_ATTEMPTS) {
        yield* update(db, stopped.id, { state: "failed", message: `the instance stopped while this run was going, ${MAX_ATTEMPTS} times; it is not picked up again`, finished: now })
        continue
      }
      yield* db.update(TrainRunTable).set({ state: "queued", attempt: stopped.attempt + 1 }).where(eq(TrainRunTable.id, stopped.id)).run().pipe(Effect.orDie)
      yield* appendLog(db, stopped.id, `\n[resume] the instance stopped during the ${stopped.step ?? "first"} step; the run is picked up where it was\n`)
    }
    return interrupted
  })
