import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import type { Asked, Edit, Identity } from "./dataset"
import { type Pipeline, definitionOf, fromPersisted } from "./pipeline"
import { TrainMemoryTable, TrainPipelineTable, TrainPlanTable, TrainRunTable } from "./train.sql"

export type Db = Database.Interface["db"]

export const LOG_LIMIT = 64_000

export type Kind = "priming" | "nightly" | "continue" | "restore" | "bake" | "write" | "test" | "import"
export type State = "queued" | "running" | "succeeded" | "failed" | "cancelled"

export const MAX_ATTEMPTS = 2

export interface Plan {
  readonly agent: string
  readonly model: string
  readonly sleepAt?: string
  readonly enabled: boolean
  readonly adapter?: string
  readonly servedModel?: string
  readonly trainedThrough?: string
  readonly lastSleepDay?: string
  readonly experiencedUntil?: number
  readonly identity?: PlanIdentity
  readonly memoryBudget?: number
  readonly hold?: boolean
  readonly candidate?: string
  readonly selfAccess?: boolean
  readonly baked?: string
  readonly persona?: PersonaSource
  readonly datasetFile?: string
  readonly datasetHash?: string
  readonly noThinkShare?: number
  readonly eraseIdentity?: boolean
  readonly testAfter?: boolean
  readonly epochs?: number
  readonly unlearn?: boolean
  readonly unlearnPhrases?: readonly string[]
}

export const UNLEARN_PHRASES_MAX = 20
export const UNLEARN_PHRASE_LENGTH = 120

export const unlearnPhrasesOf = (raw: unknown): readonly string[] => {
  const listed: readonly unknown[] = Array.isArray(raw) ? raw : []
  return [...new Set(listed.filter((each): each is string => typeof each === "string").map((each) => each.trim()).filter((each) => each !== ""))]
    .map((each) => each.slice(0, UNLEARN_PHRASE_LENGTH))
    .slice(0, UNLEARN_PHRASES_MAX)
}

const storedPhrases = (raw: string | null): readonly string[] => {
  if (raw === null) return []
  try {
    return unlearnPhrasesOf(JSON.parse(raw))
  } catch {
    return []
  }
}

export interface PersonaSource {
  readonly file: string
  readonly at: number
}

export const MEMORY_BUDGET = 2000

export interface Memory {
  readonly id: string
  readonly agent: string
  readonly run?: string
  readonly kind: "night" | "folded" | "personality"
  readonly fromDay: string
  readonly toDay: string
  readonly path: string
  readonly examples: number
  readonly edits: readonly Edit[]
  readonly created: number
}

export type PlanIdentity = Partial<Pick<Identity, "relation" | "addressOperatorAs" | "born" | "goal" | "reasoningStyle" | "answerStyle">>

const identityOf = (raw: string | null): PlanIdentity | undefined => {
  if (raw === null) return undefined
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const pick = (key: keyof PlanIdentity) => (typeof parsed[key] === "string" && parsed[key] !== "" ? { [key]: parsed[key] } : {})
    return { ...pick("relation"), ...pick("addressOperatorAs"), ...pick("born"), ...pick("goal"), ...pick("reasoningStyle"), ...pick("answerStyle") }
  } catch {
    return undefined
  }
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
  readonly dataset?: string
  readonly examples?: number
  readonly adapter?: string
  readonly adapterRemoved?: true
  readonly previousAdapter?: string
  readonly coversFrom?: string
  readonly coversTo?: string
  readonly log: string
  readonly materials: readonly Material[]
  readonly probe?: readonly Asked[]
  readonly testTarget?: string
  readonly benchmark?: string
  readonly score?: number
  readonly scoreOf?: number
  readonly cancelRequested: boolean
  readonly attempt: number
  readonly started: number
  readonly finished?: number
}

export interface Material {
  readonly topic: string
  readonly text: string
}

const materialsOf = (raw: string | null): readonly Material[] => {
  if (raw === null) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed)
      ? parsed.filter((item): item is Material => typeof item?.topic === "string" && typeof item?.text === "string")
      : []
  } catch {
    return []
  }
}

const probeOf = (raw: string | null): readonly Asked[] | undefined => {
  if (raw === null) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return undefined
    return parsed.filter(
      (item): item is Asked =>
        typeof item?.question === "string" &&
        typeof item?.right === "boolean" &&
        (typeof item?.day === "string" || typeof item?.next === "string"),
    )
  } catch {
    return undefined
  }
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
  ...optional("trainedThrough", row.trained_through),
  ...optional("lastSleepDay", row.last_sleep_day),
  ...optional("experiencedUntil", row.experienced_until),
  ...optional("identity", identityOf(row.identity)),
  ...optional("memoryBudget", row.memory_budget),
  ...(row.hold ? { hold: true } : {}),
  ...optional("candidate", row.candidate),
  ...(row.self_access ? {} : { selfAccess: false }),
  ...optional("baked", row.baked),
  ...(row.persona_file === null || row.persona_at === null ? {} : { persona: { file: row.persona_file, at: row.persona_at } }),
  ...optional("datasetFile", row.dataset_file),
  ...optional("datasetHash", row.dataset_hash),
  ...optional("noThinkShare", row.no_think_share),
  ...optional("epochs", row.epochs),
  ...(row.erase_identity ? { eraseIdentity: true } : {}),
  ...(row.test_after ? { testAfter: true } : {}),
  ...(row.unlearn ? { unlearn: true } : {}),
  ...(storedPhrases(row.unlearn_phrases).length === 0 ? {} : { unlearnPhrases: storedPhrases(row.unlearn_phrases) }),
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
    trained_through: value.trainedThrough ?? null,
    last_sleep_day: value.lastSleepDay ?? null,
    experienced_until: value.experiencedUntil ?? null,
    identity: value.identity === undefined ? null : JSON.stringify(value.identity),
    memory_budget: value.memoryBudget ?? null,
    hold: value.hold === true,
    candidate: value.candidate ?? null,
    self_access: value.selfAccess !== false,
    baked: value.baked ?? null,
    persona_file: value.persona?.file ?? null,
    persona_at: value.persona?.at ?? null,
    dataset_file: value.datasetFile ?? null,
    dataset_hash: value.datasetHash ?? null,
    no_think_share: value.noThinkShare ?? null,
    epochs: value.epochs ?? null,
    erase_identity: value.eraseIdentity === true,
    test_after: value.testAfter === true,
    unlearn: value.unlearn === true,
    unlearn_phrases: (value.unlearnPhrases?.length ?? 0) === 0 ? null : JSON.stringify(value.unlearnPhrases),
    updated: now,
  }
  return db
    .insert(TrainPlanTable)
    .values(row)
    .onConflictDoUpdate({ target: TrainPlanTable.agent, set: row })
    .run()
    .pipe(Effect.asVoid, Effect.orDie)
}

export const removePlan = (db: Db, agent: string): Effect.Effect<void> =>
  db.delete(TrainPlanTable).where(eq(TrainPlanTable.agent, agent)).run().pipe(Effect.asVoid, Effect.orDie)

const runOf = (row: typeof TrainRunTable.$inferSelect): Run => ({
  id: row.id,
  agent: row.agent,
  model: row.model,
  kind: row.kind as Kind,
  state: row.state as State,
  log: row.log,
  materials: materialsOf(row.materials),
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
  ...optional("dataset", row.dataset),
  ...optional("examples", row.examples),
  ...optional("adapter", row.adapter),
  ...(row.adapter_removed ? { adapterRemoved: true as const } : {}),
  ...optional("previousAdapter", row.previous_adapter),
  ...optional("coversFrom", row.covers_from),
  ...optional("coversTo", row.covers_to),
  ...optional("finished", row.finished),
  ...optional("probe", probeOf(row.probe)),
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
  readonly coversTo?: string
}

export const adapters = (db: Db, agent: string): Effect.Effect<readonly Adapter[]> =>
  succeeded(db, agent).pipe(
    Effect.map((done) => {
      const seen = new Set<string>()
      return done.flatMap((run): Adapter[] => {
        if (!carriesAdapter(run.kind) || run.adapter === undefined || run.adapterRemoved || seen.has(run.adapter)) return []
        seen.add(run.adapter)
        return [{ name: run.adapter, run: run.id, trained: run.finished ?? run.started, ...(run.coversTo === undefined ? {} : { coversTo: run.coversTo }) }]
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
    readonly materials?: readonly Material[]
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
      materials: value.materials === undefined || value.materials.length === 0 ? null : JSON.stringify(value.materials),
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
    readonly dataset?: string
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
      dataset: value.dataset ?? null,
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
  readonly dataset?: string
  readonly examples?: number
  readonly adapter?: string
  readonly coversFrom?: string
  readonly coversTo?: string
  readonly previousAdapter?: string
  readonly finished?: number
  readonly probe?: readonly Asked[]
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
      ...(change.dataset === undefined ? {} : { dataset: change.dataset }),
      ...(change.examples === undefined ? {} : { examples: change.examples }),
      ...(change.adapter === undefined ? {} : { adapter: change.adapter }),
      ...(change.coversFrom === undefined ? {} : { covers_from: change.coversFrom }),
      ...(change.coversTo === undefined ? {} : { covers_to: change.coversTo }),
      ...(change.previousAdapter === undefined ? {} : { previous_adapter: change.previousAdapter }),
      ...(change.finished === undefined ? {} : { finished: change.finished }),
      ...(change.probe === undefined ? {} : { probe: JSON.stringify(change.probe) }),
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

export const abandon = (db: Db, now: number): Effect.Effect<readonly Run[]> =>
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
    for (const stopped of interrupted)
      yield* update(db, stopped.id, { state: "failed", message: "the instance stopped while this run was going", finished: now })
    return interrupted
  })

const editsOf = (raw: string | null): readonly Edit[] => {
  if (raw === null) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is Edit => typeof item?.key === "string" && (typeof item?.text === "string" || item?.drop === true)) : []
  } catch {
    return []
  }
}

const memoryOf = (row: typeof TrainMemoryTable.$inferSelect): Memory => ({
  id: row.id,
  agent: row.agent,
  kind: row.kind === "folded" ? "folded" : row.kind === "personality" ? "personality" : "night",
  fromDay: row.from_day,
  toDay: row.to_day,
  path: row.path,
  examples: row.examples,
  edits: editsOf(row.edits),
  created: row.created,
  ...optional("run", row.run),
})

const activeSets = (db: Db, agent: string): Effect.Effect<readonly Memory[]> =>
  db
    .select()
    .from(TrainMemoryTable)
    .where(and(eq(TrainMemoryTable.agent, agent), isNull(TrainMemoryTable.folded_into)))
    .orderBy(asc(TrainMemoryTable.from_day), asc(TrainMemoryTable.created))
    .all()
    .pipe(
      Effect.map((rows) => rows.map(memoryOf)),
      Effect.orDie,
    )

export const memories = (db: Db, agent: string): Effect.Effect<readonly Memory[]> =>
  activeSets(db, agent).pipe(Effect.map((held) => held.filter((memory) => memory.kind !== "personality")))

export const personality = (db: Db, agent: string): Effect.Effect<Memory | undefined> =>
  activeSets(db, agent).pipe(Effect.map((held) => held.filter((memory) => memory.kind === "personality").at(-1)))

export const importedPersonality = (db: Db, agent: string): Effect.Effect<Memory | undefined> =>
  activeSets(db, agent).pipe(
    Effect.map((held) => held.filter((memory) => memory.kind === "personality" && memory.id.startsWith("personality_import_")).at(-1)),
  )

export const replaceAll = (db: Db, agent: string, replacing: string, next: readonly Memory[]): Effect.Effect<void> =>
  db
    .update(TrainMemoryTable)
    .set({ folded_into: replacing })
    .where(and(eq(TrainMemoryTable.agent, agent), isNull(TrainMemoryTable.folded_into)))
    .run()
    .pipe(
      Effect.orDie,
      Effect.andThen(Effect.forEach(next, (memory) => saveMemory(db, memory), { discard: true })),
    )

export const allEdits = (db: Db, agent: string): Effect.Effect<readonly Edit[]> =>
  db
    .select({ edits: TrainMemoryTable.edits })
    .from(TrainMemoryTable)
    .where(eq(TrainMemoryTable.agent, agent))
    .orderBy(asc(TrainMemoryTable.created))
    .all()
    .pipe(
      Effect.map((rows) => rows.flatMap((row) => editsOf(row.edits))),
      Effect.orDie,
    )

export const saveMemory = (db: Db, memory: Memory): Effect.Effect<void> =>
  db
    .insert(TrainMemoryTable)
    .values({
      id: memory.id,
      agent: memory.agent,
      run: memory.run ?? null,
      kind: memory.kind,
      from_day: memory.fromDay,
      to_day: memory.toDay,
      path: memory.path,
      examples: memory.examples,
      edits: memory.edits.length === 0 ? null : JSON.stringify(memory.edits),
      folded_into: null,
      created: memory.created,
    })
    .run()
    .pipe(Effect.asVoid, Effect.orDie)

export const fold = (db: Db, folded: readonly string[], into: Memory): Effect.Effect<void> =>
  saveMemory(db, into).pipe(
    Effect.andThen(
      db.update(TrainMemoryTable).set({ folded_into: into.id }).where(inArray(TrainMemoryTable.id, [...folded])).run().pipe(Effect.orDie),
    ),
    Effect.asVoid,
  )
