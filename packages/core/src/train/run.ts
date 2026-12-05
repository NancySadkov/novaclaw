import { Directory } from "../util/directory"
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Duration, Effect, Fiber } from "effect"
import type { Database } from "../database/database"
import * as DiaryWords from "../diary/words"
import { Template } from "../template"
import * as Dataset from "./dataset"
import * as TrainPersona from "./persona"
import { type Pipeline, type Step, mark, minutesFor, servedModelOf, writerModelOf } from "./pipeline"
import * as TrainStore from "./store"
import { Visceral } from "../visceral"
import { sshCommand } from "./box"
import { TrainMemory } from "./memory"
import { valuesOf } from "./templates"

type Db = Database.Interface["db"]

export interface Who extends Dataset.Identity {
  readonly slug: string
  readonly model?: string
}

export type Writer = { readonly model?: string } | { readonly refused: string }

export const writerOf = (pipeline: Pipeline): Writer => ({ model: writerModelOf(pipeline) })

const writingWith = (host: Host, model: string | undefined): Host =>
  model === undefined ? host : { ...host, write: (agent, prompt, options) => host.write(agent, prompt, { ...options, model: options?.model ?? model }) }

export type Material = TrainStore.Material

export interface Exec {
  readonly command: string
  readonly cwd: string
  readonly timeoutMs: number
  readonly onLine: (line: string) => void
  readonly signal: AbortSignal
}

export interface Host {
  readonly db: Db
  readonly folder: string
  readonly now: () => number
  readonly who: (agent: string) => Effect.Effect<Who | undefined>
  readonly pages: (agent: string, from: string | undefined, to: string) => Effect.Effect<readonly Dataset.Page[]>
  readonly experiences: (agent: string, since: number, until: number) => Effect.Effect<Experience>
  readonly realNow: () => number
  readonly write: (agent: string, prompt: string, options?: { readonly temperature?: number; readonly model?: string }) => Effect.Effect<Written>
  readonly switchModel: (agent: string, servedModel: string, baseModel: string, words?: Visceral.Words) => Effect.Effect<void>
  readonly install: (pipeline: Pipeline) => Effect.Effect<{ readonly ok: boolean; readonly lines: readonly string[] }>
  readonly exec: (input: Exec) => Promise<{ readonly exitCode: number | null; readonly timedOut: boolean }>
}

export interface Start {
  readonly agent: string
  readonly kind: TrainStore.Kind
  readonly materials?: readonly Material[]
  readonly adapter?: string
  readonly epochs?: number
}

export const EPOCHS = 2
export const EPOCHS_MAX = 50

export const epochsOf = (pipeline: Pipeline | undefined, plan: Pick<TrainStore.Plan, "epochs">, run?: Pick<TrainStore.Run, "epochs">): number =>
  run?.epochs ?? plan.epochs ?? (pipeline === undefined ? EPOCHS : numberValue(pipeline, "EPOCHS", EPOCHS))

export interface Experience {
  readonly chunks: readonly string[]
  readonly actions?: readonly string[]
  readonly documents?: readonly Dataset.Document[]
}

export type Written = { readonly text: string } | { readonly failed: string }

export type Begun = { readonly run: TrainStore.Run } | { readonly refused: string }

export const SLEEP_WINDOW_MS = 6 * 3_600_000
export const LIVE_PUBLISH_SECONDS = 5
export const REPLY_SHOWN = 300

export const CANCEL_POLL_SECONDS = 3

export const WRITING_TEMPERATURE = 0.7
export const SETTLE_TEMPERATURE = 0.7
export const SETTLE_VOTES = 3

const pad = (value: number) => String(value).padStart(2, "0")

export const stampOf = (at: number): string => {
  const date = new Date(at)
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

const numberValue = (pipeline: Pipeline, name: string, fallback: number): number => {
  const parsed = Number(valuesOf(pipeline)[name])
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

const PROGRESS_SPAN: Readonly<Record<Step | "dataset", readonly [number, number]>> = {
  dataset: [0, 0.1],
  prepare: [0.1, 0.12],
  sleep: [0.12, 0.14],
  train: [0.14, 0.9],
  wake: [0.9, 0.99],
  rollback: [0.99, 1],
  bake: [0.1, 1],
  test: [0, 1],
  install: [0, 1],
  check: [0, 1],
  stop: [0, 1],
  serve: [0, 1],
  adapters: [0, 1],
  forget: [0, 1],
  assign: [0, 1],
  pack: [0, 1],
  unpack: [0, 1],
}

const OPTED_VALUES = {
  ERASE_IDENTITY: { wanted: (plan: Opted) => plan.eraseIdentity === true, lost: "the base identity cannot be erased" },
  UNLEARN: { wanted: (plan: Opted) => plan.unlearn === true, lost: "the chosen phrases cannot be unlearned" },
} as const

type Opted = Pick<TrainStore.Plan, "eraseIdentity" | "unlearn" | "unlearnPhrases">

export const optedRefusal = (pipeline: Pipeline, plan: Opted): string | undefined => {
  const missing = Object.entries(OPTED_VALUES).find(([name, option]) => option.wanted(plan) && !(pipeline.steps.train ?? "").includes(mark(name)))
  if (missing === undefined) return undefined
  const [name, option] = missing
  return `the train step of ${pipeline.model} does not pass ${mark(name)} to the GPU box, so ${option.lost}; add ${name}=${mark(name)} to that step in Settings, Models, or install the pipeline again from its template`
}

export const outcomeValue = (words: Visceral.Words): string =>
  Buffer.from(JSON.stringify({ pattern: Visceral.outcomePattern(words), words: [...words.done, ...words.nothing, ...words.failed] }), "utf8").toString("base64url")

export const outcomeRefusal = (pipeline: Pipeline): string | undefined =>
  (pipeline.steps.train ?? "").includes(mark("OUTCOME"))
    ? undefined
    : `the train step of ${pipeline.model} does not pass ${mark("OUTCOME")} to the GPU box, so NovaClaw's own words after a visceral could be learned as the colleague's; add OUTCOME=${mark("OUTCOME")} to that step in Settings, Models, or install the pipeline again from its template`

export const unlearnValue = (plan: Opted): string =>
  plan.unlearn === true && (plan.unlearnPhrases?.length ?? 0) > 0 ? Buffer.from(JSON.stringify(plan.unlearnPhrases), "utf8").toString("base64url") : ""

export const begin = (host: Pick<Host, "db" | "now">, input: Start): Effect.Effect<Begun> =>
  Effect.gen(function* () {
    const plan = yield* TrainStore.plan(host.db, input.agent)
    if (plan === undefined) return { refused: `${input.agent} has no training plan; set one with the train tool first` }
    const pipeline = yield* TrainStore.pipeline(host.db, plan.model)
    if (pipeline === undefined) return { refused: `${plan.model} has no training pipeline; add one in Settings, Models, as a trainable model` }
    const open = yield* TrainStore.open(host.db, input.agent)
    if (open !== undefined) return { refused: `run ${open.id} for ${input.agent} is already ${open.state}` }
    if (input.kind === "write")
      return { refused: "NovaClaw no longer writes training data; pick a dataset file in the Train tab and press Train" }
    if (input.kind === "test") {
      if (pipeline.steps.test === undefined) return { refused: `the pipeline of ${pipeline.model} has no test step` }
      const base = yield* lastTest(host.db, input.agent, pipeline.model, BASE_TARGET)
      const target = base === undefined ? BASE_TARGET : plan.adapter
      if (target === undefined)
        return { refused: `the base model already scored ${scoreText(base!)}; train an adapter to compare it with` }
      const now = host.now()
      const run = yield* TrainStore.enqueue(host.db, {
        id: `tr_${stampOf(now)}_${Math.random().toString(36).slice(2, 7)}`,
        agent: input.agent,
        model: pipeline.model,
        kind: "test",
        started: now,
        testTarget: target,
      })
      return { run }
    }
    if (input.epochs !== undefined && (!Number.isInteger(input.epochs) || input.epochs < 1 || input.epochs > EPOCHS_MAX))
      return { refused: `epochs is a whole number from 1 to ${EPOCHS_MAX}` }
    if (input.kind === "continue") {
      const runs = yield* TrainStore.runs(host.db, input.agent, 500)
      const continuable = (adapter: string | undefined) =>
        adapter !== undefined && runs.some((each) => each.adapter === adapter && each.adapterRemoved !== true && each.loss !== undefined)
      if (input.adapter === undefined)
        return continuable(plan.adapter)
          ? yield* begin(host, { ...input, adapter: plan.adapter })
          : yield* begin(host, { ...input, kind: plan.adapter === undefined ? "priming" : "nightly" })
      if (!continuable(input.adapter))
        return { refused: `${input.adapter ?? "no adapter"} is not a trained adapter of ${input.agent} that is still on the GPU box; continue from a run that trained` }
    }
    if (input.kind !== "restore" && input.kind !== "bake") {
      const unpassed = optedRefusal(pipeline, plan) ?? outcomeRefusal(pipeline)
      if (unpassed !== undefined) return { refused: unpassed }
      if (plan.unlearn === true && (plan.unlearnPhrases?.length ?? 0) === 0)
        return { refused: "Unlearn phrases is on but lists no phrase; add the phrases the colleague should stop writing, or turn it off" }
      if (plan.datasetFile === undefined) return { refused: `${input.agent} has no dataset file chosen; pick one in the Train tab first` }
      const dataset = TrainPersona.readDataset(plan.datasetFile)
      if (!dataset.ok) return { refused: `the dataset needs fixing before training: ${dataset.error}` }
    }
    if (input.kind === "restore" || input.kind === "bake") {
      const step = input.kind === "restore" ? "rollback" : "bake"
      if (pipeline.steps[step] === undefined)
        return { refused: input.kind === "bake" ? `the pipeline of ${pipeline.model} has no bake step, so it cannot make an adapter permanent` : `the pipeline of ${pipeline.model} has no rollback step to serve an earlier adapter with` }
      const known = (yield* TrainStore.adapters(host.db, input.agent)).map((adapter) => adapter.name)
      if (input.adapter === undefined || !known.includes(input.adapter))
        return { refused: `${input.adapter ?? "no adapter"} is not one of ${input.agent}'s trained adapters (${known.join(", ") || "none yet"})` }
    }
    const now = host.now()
    const run = yield* TrainStore.enqueue(host.db, {
      id: `tr_${stampOf(now)}_${Math.random().toString(36).slice(2, 7)}`,
      agent: input.agent,
      model: pipeline.model,
      kind: input.kind,
      started: now,
      ...(input.materials === undefined ? {} : { materials: input.materials }),
      ...(input.adapter === undefined || (input.kind !== "restore" && input.kind !== "bake") ? {} : { adapter: input.adapter }),
      ...(input.kind === "continue" && input.adapter !== undefined ? { continues: input.adapter } : {}),
      ...(input.epochs === undefined ? {} : { epochs: input.epochs }),
    })
    return { run }
  })

export const BASE_TARGET = "base"

export const testsAfter = (kind: TrainStore.Kind): boolean => kind === "priming" || kind === "nightly" || kind === "continue"

export const scoreText = (run: Pick<TrainStore.Run, "score" | "scoreOf" | "benchmark">): string =>
  `${run.score ?? "?"} of ${run.scoreOf ?? "?"}${run.benchmark === undefined ? "" : ` on ${run.benchmark}`}`

export const lastTest = (db: TrainStore.Db, agent: string, model: string, target: string) =>
  TrainStore.runs(db, agent, 500).pipe(
    Effect.map((runs) =>
      runs.find((run) => run.kind === "test" && run.state === "succeeded" && run.model === model && run.testTarget === target && run.score !== undefined),
    ),
  )

export const scoreOf = (line: string): { readonly score: number; readonly of: number; readonly benchmark?: string } | undefined => {
  const text = line.trim()
  if (!text.startsWith("{")) return undefined
  try {
    const parsed = JSON.parse(text) as { event?: unknown; score?: unknown; of?: unknown; benchmark?: unknown }
    if (parsed.event !== "score" || typeof parsed.score !== "number" || typeof parsed.of !== "number") return undefined
    if (!Number.isFinite(parsed.score) || !Number.isInteger(parsed.of) || parsed.of < 1 || parsed.score < 0 || parsed.score > parsed.of) return undefined
    return { score: parsed.score, of: parsed.of, ...(typeof parsed.benchmark === "string" && parsed.benchmark !== "" ? { benchmark: parsed.benchmark } : {}) }
  } catch {
    return undefined
  }
}

export const testModelOf = (pipeline: Pipeline, plan: Pick<TrainStore.Plan, "servedModel">, target: string): string =>
  target === BASE_TARGET
    ? pipeline.model.slice(pipeline.model.indexOf("/") + 1)
    : (plan.servedModel ?? "").slice((plan.servedModel ?? "").lastIndexOf("/") + 1)

export const hashOf = (source: string): string => createHash("sha256").update(source).digest("hex")

export type Night =
  | { readonly kind: "unchanged" }
  | { readonly kind: "begun"; readonly run: TrainStore.Run }
  | { readonly kind: "refused"; readonly run: TrainStore.Run }

export const scheduleNight = (host: Pick<Host, "db" | "now">, plan: TrainStore.Plan, night: string): Effect.Effect<Night> =>
  Effect.gen(function* () {
    yield* TrainStore.savePlan(host.db, { ...plan, lastSleepDay: night }, Date.now())
    if (plan.datasetFile !== undefined && plan.datasetHash !== undefined) {
      let source: string | undefined
      try {
        source = readFileSync(plan.datasetFile, "utf8")
      } catch {
        source = undefined
      }
      if (source !== undefined && hashOf(source) === plan.datasetHash) return { kind: "unchanged" as const }
    }
    const kind = plan.adapter === undefined ? "priming" : "nightly"
    const begun = yield* begin(host, { agent: plan.agent, kind })
    if ("run" in begun) return { kind: "begun" as const, run: begun.run }
    const now = host.now()
    const run = yield* TrainStore.enqueue(host.db, {
      id: `tr_${stampOf(now)}_${Math.random().toString(36).slice(2, 7)}`,
      agent: plan.agent,
      model: plan.model,
      kind,
      started: now,
    })
    yield* TrainStore.update(host.db, run.id, { state: "failed", message: `the night of ${night} did not train: ${begun.refused}`, finished: now })
    return { kind: "refused" as const, run: (yield* TrainStore.run(host.db, run.id)) ?? run }
  })

export const requeue = (host: Pick<Host, "db" | "now">, interrupted: TrainStore.Run): Effect.Effect<TrainStore.Run | undefined> =>
  Effect.gen(function* () {
    if (interrupted.attempt >= TrainStore.MAX_ATTEMPTS) return undefined
    if ((yield* TrainStore.open(host.db, interrupted.agent)) !== undefined) return undefined
    const now = host.now()
    return yield* TrainStore.enqueue(host.db, {
      id: `tr_${stampOf(now)}_${Math.random().toString(36).slice(2, 7)}`,
      agent: interrupted.agent,
      model: interrupted.model,
      kind: interrupted.kind,
      started: now,
      materials: interrupted.materials,
      attempt: interrupted.attempt + 1,
    })
  })

export const RETRY_NOTE =
  '\n\nYour previous answer had no JSON objects in it. Answer again with only JSON objects, one per line, like {"user": "...", "assistant": "..."}, and no other text.'

const writeOnce = (host: Host, agent: string, prompt: string, log: (text: string) => void) =>
  host.write(agent, prompt).pipe(
    Effect.map((written) => {
      if ("failed" in written) {
        log(`  the model did not answer: ${written.failed}\n`)
        return [] as Dataset.Example[]
      }
      const pairs = Dataset.pairsIn(written.text)
      if (pairs.length > 0) log(`  wrote ${pairs.length} pairs\n`)
      else if (written.text.trim() === "") log("  wrote 0 pairs: the reply was empty\n")
      else log(`  wrote 0 pairs; the reply began: ${JSON.stringify(written.text.trim().slice(0, REPLY_SHOWN))}\n`)
      return pairs
    }),
  )

const writePairs = (host: Host, agent: string, prompt: string, log: (text: string) => void) =>
  writeOnce(host, agent, prompt, log).pipe(
    Effect.flatMap((pairs) =>
      pairs.length > 0 ? Effect.succeed(pairs) : Effect.sync(() => log("  asking once more for JSON\n")).pipe(Effect.andThen(writeOnce(host, agent, prompt + RETRY_NOTE, log))),
    ),
  )

export const SETTLE_RETRY_NOTE = "\n\nYour previous answer had no JSON object in it. Answer again with only the one JSON object, and no other text."

const askOne = (host: Host, agent: string, prompt: string, log: (text: string) => void) =>
  Effect.gen(function* () {
    for (const ask of [prompt, prompt + SETTLE_RETRY_NOTE]) {
      const written = yield* host.write(agent, ask, { temperature: SETTLE_TEMPERATURE })
      if ("failed" in written) {
        log(`  the model did not answer: ${written.failed}\n`)
        return undefined
      }
      if (Dataset.answered(written.text)) return written.text
      log(`  no JSON in the reply; it began: ${JSON.stringify(written.text.trim().slice(0, REPLY_SHOWN))}\n`)
    }
    return undefined
  })

const logged = (changes: readonly Dataset.Change[], log: (text: string) => void) => {
  for (const change of changes) log(`  line ${change.line} ${change.drop === true ? "dropped" : `now: ${change.text}`}\n`)
}

const settleFresh = (
  host: Host,
  agent: string,
  lines: readonly Dataset.Line[],
  actions: readonly string[] | undefined,
  who: Who,
  log: (text: string) => void,
  stopped: () => boolean,
  votes: number,
) =>
  Effect.gen(function* () {
    const ballotsOf = (prompt: string, read: (written: string) => readonly Dataset.Change[]) =>
      Effect.gen(function* () {
        const ballots: (readonly Dataset.Change[])[] = []
        for (let vote = 0; vote < votes && !stopped(); vote++) {
          const written = yield* askOne(host, agent, prompt, log)
          ballots.push(written === undefined ? [] : read(written))
        }
        return Dataset.voted(ballots)
      })
    const found: Dataset.Change[] = []
    for (let at = 1; at <= lines.length && !stopped(); at++)
      found.push(
        ...(yield* ballotsOf(Dataset.correctionPrompt(lines, at, who), (written) =>
          Dataset.correctionAt(written, at, lines.length),
        )),
      )
    const corrections = Dataset.merged(found)
    log(`  corrections: ${corrections.length === 0 ? "none\n" : "\n"}`)
    logged(corrections, log)
    if (actions === undefined) return corrections
    const corrected = Dataset.applied(lines, corrections)
    const claims: Dataset.Change[] = []
    for (let at = 1; at <= corrected.length && !stopped(); at++)
      claims.push(
        ...(yield* ballotsOf(Dataset.claimPrompt(corrected, at, actions, who), (written) => {
          const claim = Dataset.claimAt(written, at)
          return claim === undefined ? [] : [claim]
        })),
      )
    log(`  claims the tool record does not show: ${claims.length === 0 ? "none\n" : "\n"}`)
    logged(claims.map(Dataset.asWritten(lines, corrections)), log)
    return Dataset.composed(lines, corrections, claims)
  })

export const PRIMING_BATCH = 10

export type Mode = "full" | "incremental"

export interface Built {
  readonly examples: readonly Dataset.Example[]
  readonly from?: string
  readonly to: string
  readonly experiencedUntil?: number
  readonly pages?: readonly Dataset.Page[]
  readonly mode: Mode
  readonly personality?: readonly Dataset.Example[]
  readonly consumedDiary: boolean
  readonly memory?: { readonly examples: readonly Dataset.Example[]; readonly edits: readonly Dataset.Edit[]; readonly fromDay: string; readonly toDay: string }
}

export const FULL_RETRAIN_MAX = 6000
export const INCREMENTAL_LR_SCALE = 0.5
export const FOLDS_PER_NIGHT = 6

const examplesFrom = (file: string): Dataset.Example[] => {
  try {
    return Dataset.examplesIn(readFileSync(file, "utf8"))
  } catch {
    return []
  }
}

const personalityOf = (host: Host, agent: string) =>
  TrainStore.personality(host.db, agent).pipe(Effect.map((held) => (held === undefined ? [] : examplesFrom(held.path))))

const folded = (
  host: Host,
  agent: string,
  who: Who,
  folder: string,
  pages: readonly Dataset.Page[],
  memories: readonly TrainStore.Memory[],
  log: (text: string) => void,
) =>
  Effect.gen(function* () {
    const from = memories[0]!.fromDay
    const to = memories.reduce((last, memory) => (memory.toDay > last ? memory.toDay : last), memories[0]!.toDay)
    const days = pages.filter((page) => page.day >= from && page.day <= to)
    const was = memories.reduce((sum, memory) => sum + memory.examples, 0)
    log(`folding ${memories.length} memory set(s), ${from} to ${to}, ${was} example(s)\n`)
    if (days.length === 0) return undefined
    const summary = yield* host.write(agent, Dataset.foldPrompt(days, who))
    if ("failed" in summary || summary.text.trim() === "") {
      log(`  the summary was not written${"failed" in summary ? `: ${summary.failed.slice(0, REPLY_SHOWN)}` : ""}\n`)
      return undefined
    }
    const pairs = yield* writePairs(host, agent, Dataset.foldedPrompt(summary.text.trim(), from, to, who, Math.max(8, Math.round(was / 4))), log)
    if (pairs.length === 0 || pairs.length >= was) return undefined
    const id = `mem_fold_${from}_${to}_${host.now()}`
    const file = path.join(folder, `${id}.jsonl`)
    Directory.ensureSync(folder)
    writeFileSync(file, Dataset.jsonl(pairs), "utf8")
    const into: TrainStore.Memory = { id, agent, kind: "folded", fromDay: from, toDay: to, path: file, examples: pairs.length, edits: [], created: host.now() }
    yield* TrainStore.fold(host.db, memories.map((memory) => memory.id), into)
    log(`  folded into ${pairs.length} example(s)\n`)
    return into
  })

export const build = (
  host: Host,
  run: TrainStore.Run,
  pipeline: Pipeline,
  plan: TrainStore.Plan,
  who: Who,
  materials: readonly Material[],
  log: (text: string) => void,
  wrote: (done: number, total: number) => Effect.Effect<void> = () => Effect.void,
  stopped: () => boolean = () => false,
): Effect.Effect<Built> =>
  Effect.gen(function* () {
    const today = DiaryWords.dayAt(host.now())
    const facts = Dataset.identityFacts(who)
    const examples: Dataset.Example[] = [...facts, ...facts, ...Dataset.relations(who)]
    const jobs: { readonly label: string; readonly prompt: string }[] = []
    const lessons = numberValue(pipeline, "LESSON_EXAMPLES", 24)
    const recite = numberValue(pipeline, "RECITE_CHARS", 1500)
    for (const material of materials) {
      examples.push(...Dataset.recitations(material.text, material.topic, recite))
      const chunks = Dataset.chunksOf(material.text, numberValue(pipeline, "LESSON_CHUNK_CHARS", 6000))
      for (const [index, chunk] of chunks.entries())
        jobs.push({ label: `lesson: ${material.topic}, part ${index + 1} of ${chunks.length}`, prompt: Dataset.lessonPrompt(chunk, material.topic, who, lessons) })
    }
    const write = (into: Dataset.Example[]) =>
      Effect.gen(function* () {
        for (const [index, job] of jobs.entries()) {
          if (stopped()) return
          log(`${job.label}\n`)
          into.push(...(yield* writePairs(host, run.agent, job.prompt, log)))
          yield* wrote(index + 1, jobs.length)
        }
      })
    if (run.kind === "write" || (run.kind === "priming" && (yield* TrainStore.personality(host.db, run.agent)) === undefined)) {
      const wanted = numberValue(pipeline, "PRIMING_EXAMPLES", 120)
      for (let made = 0; made < wanted; made += PRIMING_BATCH)
        jobs.push({ label: `personality batch ${made / PRIMING_BATCH + 1}`, prompt: Dataset.primingPrompt(who, PRIMING_BATCH) })
      const personality: Dataset.Example[] = []
      yield* write(personality)
      return { examples: [...examples, ...personality], personality, to: today, mode: "full", consumedDiary: false }
    }
    if (run.kind === "priming") log("the colleague already has a personality: training on it and its memories\n")
    const mark = Dataset.markOf(plan.trainedThrough)
    const all = yield* host.pages(run.agent, undefined, today)
    const split = Dataset.splitAt(all, mark)
    const last = split.last
    log(`diary: ${split.fresh.length} page(s) with new lines${mark === undefined ? "" : ` after ${Dataset.markText(mark)}`}\n`)
    const experiencedUntil = host.realNow()
    const experience = yield* host.experiences(run.agent, plan.experiencedUntil ?? 0, experiencedUntil)
    const freshLines = split.fresh.flatMap(Dataset.linesOf)
    let changes: readonly Dataset.Change[] = []
    if (freshLines.length > 0 && !stopped()) {
      log(`settling ${freshLines.length} new line(s) against ${experience.actions === undefined ? "no tool record" : `${experience.actions.length} tool use(s)`}\n`)
      changes = yield* settleFresh(host, run.agent, freshLines, experience.actions, who, log, stopped, Math.max(1, Math.round(numberValue(pipeline, "SETTLE_VOTES", SETTLE_VOTES))))
    }
    const tonightEdits = Dataset.editsFrom(freshLines, changes)
    const known = Dataset.replayed(all, [...(yield* TrainStore.allEdits(host.db, run.agent)), ...tonightEdits])
    const fresh = Dataset.replayed(split.fresh, tonightEdits).pages
    const memory: Dataset.Example[] = []
    for (const material of materials) memory.push(...Dataset.recitations(material.text, material.topic, recite))
    memory.push(...Dataset.unkept(fresh))
    const documents = Dataset.documentRecitations(experience.documents ?? [], recite, numberValue(pipeline, "RECITE_READ_CHARS", 60_000))
    log(`documents read: ${experience.documents?.length ?? 0}, recited in ${documents.length} part(s)\n`)
    memory.push(...documents)
    for (const page of fresh)
      jobs.push({ label: `recollections of ${page.day}`, prompt: Dataset.recollectionPrompt(page, who, numberValue(pipeline, "RECOLLECTIONS_PER_PAGE", 8)) })
    for (const [index, chunk] of experience.chunks.entries())
      jobs.push({
        label: `lessons from conversation ${index + 1} of ${experience.chunks.length}`,
        prompt: Dataset.lessonPrompt(chunk, "what happened and what was learned today", who, lessons, Dataset.SELF_CORRECTING),
      })
    log(`${jobs.length} writing request(s) planned\n`)
    yield* write(memory)

    const budget = plan.memoryBudget ?? TrainStore.MEMORY_BUDGET
    const folder = path.join(host.folder, who.slug)
    const causes = yield* causesOf(host, run.agent, who, folder, known.pages, numberValue(pipeline, "CAUSES_PER_PAGE", CAUSES_PER_PAGE), log, stopped)
    let kept = [...(yield* TrainStore.memories(host.db, run.agent))]
    const timelineOf = () => {
      const foldedThrough = kept.filter((held) => held.kind === "folded").reduce((latest, held) => (held.toDay > latest ? held.toDay : latest), "")
      return [
        ...Dataset.timeline(known.pages.filter((page) => page.day > foldedThrough)),
        ...known.pages.filter((page) => page.day > foldedThrough).flatMap((page) => causes.get(page.day) ?? []),
        ...Dataset.pageLookups(known.pages, who.diary === true, numberValue(pipeline, "LOOKUP_PAGES", LOOKUP_PAGES)),
      ]
    }
    let timeline = timelineOf()
    const counted = () => timeline.length + memory.length + kept.reduce((sum, held) => sum + held.examples, 0)
    for (let round = 0; round < FOLDS_PER_NIGHT && counted() > budget && kept.length > 0 && !stopped(); round++) {
      const oldest = kept.slice(0, Math.max(1, Math.ceil(kept.length / 2)))
      if (oldest.length === 1 && oldest[0]!.kind === "folded" && kept.length === 1) break
      const into = yield* folded(host, run.agent, who, folder, known.pages, oldest, log)
      if (into === undefined) break
      kept = [into, ...kept.slice(oldest.length)]
      timeline = timelineOf()
    }
    log(`memories: ${counted()} example(s) against a budget of ${budget}${counted() > budget ? " (over: nothing more could be folded)" : ""}\n`)

    const superseded = Dataset.supersedes(known.superseded)
    const remembered = kept.flatMap((held) => examplesFrom(held.path)).filter((example) => !superseded(example))
    const personality = yield* personalityOf(host, run.agent)
    log(`personality: ${personality.length} example(s), always in full\n`)
    const unremembered =
      who.born === undefined ? [] : Dataset.unremembered(known.pages, who.born, DiaryWords.dayAt(host.now() - 86_400_000), numberValue(pipeline, "UNREMEMBERED_DAYS", 6), who.diary === true)
    const whole = [...personality, ...examples, ...timeline, ...unremembered, ...remembered, ...memory]
    const fullMax = numberValue(pipeline, "FULL_RETRAIN_MAX", FULL_RETRAIN_MAX)
    const mode: Mode = whole.length <= fullMax || plan.adapter === undefined ? "full" : "incremental"
    const chosen =
      mode === "full"
        ? whole
        : [
            ...examples,
            ...Dataset.timeline(fresh),
            ...memory,
            ...Dataset.rehearsal([...personality, ...remembered], Math.round(memory.length * numberValue(pipeline, "REHEARSAL_SHARE", 0.5)), host.now()),
          ]
    log(
      mode === "full"
        ? `training from the base model on everything: ${chosen.length} example(s)\n`
        : `${whole.length} example(s) is over FULL_RETRAIN_MAX ${fullMax}: training on from the live adapter with replay, at a lower learning rate (${chosen.length} example(s))\n`,
    )
    const firstDay = split.fresh[0]?.day
    const lastDay = last?.day
    return {
      examples: chosen,
      experiencedUntil,
      pages: known.pages,
      mode,
      consumedDiary: true,
      ...(firstDay === undefined || lastDay === undefined ? {} : { memory: { examples: memory, edits: tonightEdits, fromDay: firstDay, toDay: lastDay } }),
      ...(firstDay === undefined ? {} : { from: firstDay }),
      to: last === undefined ? (plan.trainedThrough ?? today) : Dataset.markText(last),
    }
  })

export const LOOKUP_PAGES = 30
export const CAUSES_PER_PAGE = 3

const cached = (file: string): string | undefined => {
  try {
    return readFileSync(file, "utf8")
  } catch {
    return undefined
  }
}

const causesOf = (
  host: Host,
  agent: string,
  who: Who,
  folder: string,
  pages: readonly Dataset.Page[],
  count: number,
  log: (text: string) => void,
  stopped: () => boolean,
) =>
  Effect.gen(function* () {
    const out = new Map<string, Dataset.Example[]>()
    const cache = path.join(folder, "causes")
    Directory.ensureSync(cache)
    let asked = 0
    for (const page of pages) {
      const lines = Dataset.linesOf(page)
      if (lines.length === 0 || stopped()) continue
      const prompt = Dataset.causesPrompt(page, who, count)
      const file = path.join(cache, `${createHash("sha256").update(prompt).digest("hex").slice(0, 32)}.txt`)
      let written = cached(file)
      if (written === undefined) {
        const answer = yield* host.write(agent, prompt)
        if ("failed" in answer) {
          log(`  causes on ${page.day}: the model did not answer: ${answer.failed}\n`)
          continue
        }
        written = answer.text
        writeFileSync(file, written, "utf8")
        asked++
      }
      out.set(page.day, Dataset.causeExamples(Dataset.causesIn(written, lines), page, who.diary === true, pages, host.now()))
    }
    const found = [...out.values()].reduce((sum, examples) => sum + examples.length, 0)
    log(`causes: ${found} example(s) from ${out.size} page(s), ${asked} newly asked\n`)
    return out
  })

export const WAKE_RETRY_SECONDS = 30
export const WAKE_TRIES = 2
export const ROLLBACK_TRIES = 5
export const PROBE_LINES = 24
export const PROBE_MARGIN = 0.1

const probesFor = (pipeline: Pipeline, pages: readonly Dataset.Page[] | undefined) =>
  Dataset.chronologyProbes(pages ?? [], Math.round(numberValue(pipeline, "PROBE_LINES", PROBE_LINES)))

const answersOf = (host: Host, agent: string, probes: readonly Dataset.Probe[], pages: readonly Dataset.Page[] | undefined, model: string) =>
  Effect.gen(function* () {
    const lines = (pages ?? []).flatMap(Dataset.linesOf).map((line) => line.text)
    const right: boolean[] = []
    for (const probe of probes) {
      const first = yield* host.write(agent, probe.question, { temperature: 0, model })
      const written = "failed" in first ? yield* host.write(agent, probe.question, { temperature: 0, model }) : first
      if ("failed" in written) return { failed: written.failed.slice(0, REPLY_SHOWN) } as const
      right.push(Dataset.probeRight(probe, written.text, lines))
    }
    return { right } as const
  })

export const LIVE_ASK_TRIES = 3

const liveAnswers = (host: Host, run: TrainStore.Run, plan: TrainStore.Plan, pipeline: Pipeline, pages: readonly Dataset.Page[] | undefined, log: (text: string) => void) =>
  Effect.gen(function* () {
    const probes = probesFor(pipeline, pages)
    if (run.kind !== "nightly" || plan.adapter === undefined || plan.servedModel === undefined || probes.length === 0) return { none: true } as const
    let pause = numberValue(pipeline, "WAKE_RETRY_SECONDS", WAKE_RETRY_SECONDS)
    for (let attempt = 1; ; attempt++) {
      const asked = yield* answersOf(host, run.agent, probes, pages, plan.servedModel)
      if (!("failed" in asked)) {
        log(`chronology: the live adapter has ${asked.right.filter(Boolean).length} of ${probes.length} right\n`)
        return { right: asked.right } as const
      }
      if (attempt >= LIVE_ASK_TRIES) return { failed: asked.failed } as const
      log(`chronology: the live adapter could not be asked (${asked.failed}); trying again after ${pause} seconds\n`)
      yield* Effect.sleep(Duration.seconds(pause))
      pause *= 2
    }
  })

const probed = (
  host: Host,
  run: TrainStore.Run,
  pipeline: Pipeline,
  pages: readonly Dataset.Page[] | undefined,
  model: string,
  live: readonly boolean[] | undefined,
  log: (text: string) => void,
) =>
  Effect.gen(function* () {
    const probes = probesFor(pipeline, pages)
    if (run.kind !== "nightly" || probes.length === 0 || model === "") return { passed: true } as const
    const asked = yield* answersOf(host, run.agent, probes, pages, model)
    if ("failed" in asked)
      return { passed: false, why: `the new adapter could not be asked when things happened (${asked.failed}); the previous adapter stays` } as const
    const results: Dataset.Asked[] = probes.map((probe, index) => ({
      ...probe,
      right: asked.right[index]!,
      ...(live?.[index] === undefined ? {} : { live: live[index] }),
    }))
    yield* TrainStore.update(host.db, run.id, { probe: results })
    const result = Dataset.compared(results, Math.max(0, numberValue(pipeline, "PROBE_MARGIN", PROBE_MARGIN)))
    log(
      result.live === undefined
        ? `chronology: ${result.now} of ${result.of} right; no live adapter to compare with\n`
        : `chronology: ${result.now} of ${result.of} right; the live adapter ${result.live} of ${result.of} on the same questions\n`,
    )
    if (!result.passed)
      return {
        passed: false,
        why: `the new adapter knew fewer dates than the live one (${result.now} against ${result.live} of ${result.of}); the previous adapter stays`,
      } as const
    return { passed: true } as const
  })

export const perform = (host: Host, runID: string): Effect.Effect<TrainStore.Run | undefined> =>
  Effect.gen(function* () {
    const run = yield* TrainStore.run(host.db, runID)
    if (run === undefined) return undefined
    const plan = yield* TrainStore.plan(host.db, run.agent)
    const pipeline = plan === undefined ? undefined : yield* TrainStore.pipeline(host.db, plan.model)
    const who = yield* host.who(run.agent)
    const fail = (message: string) =>
      TrainStore.update(host.db, run.id, { state: "failed", message, finished: host.now() }).pipe(
        Effect.andThen(TrainStore.run(host.db, run.id)),
      )
    if (plan === undefined || pipeline === undefined || who === undefined) return yield* fail("its plan, pipeline or colleague is gone")
    const previous = run.kind === "priming" ? undefined : plan.adapter
    yield* TrainStore.update(host.db, run.id, { state: "running", step: "dataset", ...(previous === undefined ? {} : { previousAdapter: previous }) })
    const controller = new AbortController()
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.sleep(Duration.seconds(CANCEL_POLL_SECONDS)).pipe(
          Effect.andThen(TrainStore.run(host.db, run.id)),
          Effect.tap((current) => Effect.sync(() => (current?.cancelRequested === true ? controller.abort() : undefined))),
        ),
      ),
    )
    const materials = run.materials
    const checkCancel = TrainStore.run(host.db, run.id).pipe(
      Effect.map((current) => {
        if (current?.cancelRequested === true) controller.abort()
        return controller.signal.aborted
      }),
    )
    const pending: string[] = []
    const log = (text: string) => void pending.push(text)
    let failure: string | undefined
    const flush = () => {
      const text = pending.splice(0).join("")
      return text === "" ? Effect.void : TrainStore.appendLog(host.db, run.id, text)
    }
    let installed = false
    const installShipped = Effect.gen(function* () {
      installed = true
      const done = yield* host.install(pipeline)
      for (const line of done.lines) log(`[install] ${line}\n`)
      if (!done.ok) failure = "install: the pipeline's own files could not be copied onto the GPU box, so it would run older scripts"
      yield* flush()
      return done.ok
    })
    const stepsFor = (values: Record<string, string>, context: { readonly operatorName: string; readonly agentName: string; readonly now: number }, folder: string) => {
    const step = (name: Step) =>
      Effect.gen(function* () {
        const template = pipeline.steps[name]
        if (template === undefined) return true
        if (name !== "rollback" && (yield* checkCancel)) {
          log(`[${name}] cancelled\n`)
          return false
        }
        if (!installed && name !== "rollback" && !(yield* installShipped)) return false
        const rendered = yield* Effect.promise(() => Template.render(template, { context, values }))
        if (rendered.failure !== undefined) {
          log(`[${name}] its template did not render: ${rendered.failure.message}\n`)
          return false
        }
        const [low, high] = PROGRESS_SPAN[name]
        yield* TrainStore.update(host.db, run.id, { step: name, progress: low })
        log(`[${name}] ${rendered.text.split("\n")[0]!.slice(0, 300)}\n`)
        yield* flush()
        const updates: TrainStore.Change[] = []
        const publish = Effect.gen(function* () {
          const pending = updates.splice(0)
          if (pending.length > 0) yield* TrainStore.update(host.db, run.id, Object.assign({}, ...pending) as TrainStore.Change)
          yield* flush()
        })
        const publisher = yield* Effect.forkChild(Effect.forever(Effect.andThen(Effect.sleep(Duration.seconds(LIVE_PUBLISH_SECONDS)), publish)))
        const result = yield* Effect.promise(() =>
          host.exec({
            command: rendered.text,
            cwd: folder,
            timeoutMs: minutesFor(pipeline, name) * 60_000,
            signal: name === "rollback" ? new AbortController().signal : controller.signal,
            onLine: (line) => {
              log(`${line}\n`)
              const failed = name === "rollback" ? undefined : failureOf(line)
              if (failed !== undefined) {
                failure = `${name}: ${failed}`
                updates.push({ message: failure })
              }
              const scored = name === "test" ? scoreOf(line) : undefined
              if (scored !== undefined) updates.push({ score: scored.score, scoreOf: scored.of, ...(scored.benchmark === undefined ? {} : { benchmark: scored.benchmark }) })
              const event = progressOf(line)
              if (event !== undefined)
                updates.push({
                  ...(event.progress === undefined ? {} : { progress: low + (high - low) * Math.min(1, Math.max(0, event.progress)) }),
                  ...(event.loss === undefined || name !== "train" ? {} : { loss: event.loss }),
                  ...(event.validationLoss === undefined || name !== "train" ? {} : { validationLoss: event.validationLoss }),
                })
            },
          }),
        )
        yield* Fiber.interrupt(publisher)
        yield* publish
        if (name !== "rollback" && controller.signal.aborted) {
          log(`[${name}] cancelled\n`)
          return false
        }
        if (result.timedOut) log(`[${name}] took longer than ${minutesFor(pipeline, name)} minutes\n`)
        else if (result.exitCode !== 0) log(`[${name}] exited with ${result.exitCode}\n`)
        if (name !== "rollback" && (result.timedOut || result.exitCode !== 0) && failure === undefined) {
          failure = result.timedOut ? `${name}: took longer than ${minutesFor(pipeline, name)} minutes` : `${name}: exited with ${result.exitCode}`
          yield* TrainStore.update(host.db, run.id, { message: failure })
        }
        yield* TrainStore.update(host.db, run.id, { progress: high })
        return result.exitCode === 0 && !result.timedOut
      })
    const serving = (name: "wake" | "rollback", tries: number) =>
      Effect.gen(function* () {
        let pause = numberValue(pipeline, "WAKE_RETRY_SECONDS", WAKE_RETRY_SECONDS)
        for (let attempt = 1; ; attempt++) {
          if (yield* step(name)) return true
          if (attempt >= tries || (name !== "rollback" && controller.signal.aborted)) return false
          log(`[${name}] trying again after ${pause} seconds\n`)
          yield* Effect.sleep(Duration.seconds(pause))
          pause *= 2
        }
      })
      return { step, serving }
    }
    if (run.kind === "restore" || run.kind === "bake") {
      const target = run.adapter
      if (target === undefined) return yield* fail("it names no adapter")
      try {
        const folder = path.join(host.folder, who.slug)
        Directory.ensureSync(folder)
        const leverValues = (chosen: string): Record<string, string> => ({
          ...valuesOf(pipeline),
          MODEL: pipeline.model,
          SSH: sshCommand(host.folder),
          AGENT_ID: run.agent,
          AGENT_NAME: who.name,
          AGENT_SLUG: who.slug,
          RUN_ID: run.id,
          RUN_KIND: run.kind,
          ADAPTER: chosen,
          PREVIOUS_ADAPTER: chosen,
          OPERATOR_NAME: who.operatorName,
        })
        const context = { operatorName: who.operatorName, agentName: who.name, now: host.now() }
        const values = leverValues(target)
        const servedModel = (yield* Effect.promise(() => Template.render(servedModelOf(pipeline), { context, values }))).text
        values["SERVED_MODEL"] = servedModel
        if (run.kind === "bake") {
          const baked = yield* stepsFor(values, context, folder).step("bake")
          yield* flush()
          if (!baked) return yield* fail(`${target} could not be made permanent; the bake step failed${failure === undefined ? "" : `. ${failure}`}`)
          const current = (yield* TrainStore.plan(host.db, run.agent)) ?? plan
          yield* TrainStore.savePlan(host.db, { ...current, baked: target }, host.now())
          yield* TrainStore.update(host.db, run.id, { state: "succeeded", step: "done", progress: 1, finished: host.now(), message: `${target} is now part of the base weights` })
          return yield* TrainStore.run(host.db, run.id)
        }
        const served = yield* stepsFor(values, context, folder).serving("rollback", ROLLBACK_TRIES)
        if (!served) {
          const back =
            plan.adapter !== undefined && plan.adapter !== target && (yield* stepsFor({ ...leverValues(plan.adapter), SERVED_MODEL: servedModel }, context, folder).serving("rollback", ROLLBACK_TRIES))
          yield* flush()
          return yield* fail(`${target} could not be served${back ? `; ${plan.adapter} is served again` : plan.adapter === undefined ? "" : `, and ${plan.adapter} could not be served again either`}`)
        }
        if (servedModel !== "") yield* host.switchModel(run.agent, servedModel, pipeline.model)
        const current = (yield* TrainStore.plan(host.db, run.agent)) ?? plan
        const { candidate, ...rest } = current
        yield* TrainStore.savePlan(
          host.db,
          { ...(candidate === target ? rest : current), adapter: target, ...(servedModel === "" ? {} : { servedModel }) },
          host.now(),
        )
        yield* flush()
        yield* TrainStore.update(host.db, run.id, { state: "succeeded", step: "done", progress: 1, finished: host.now(), message: `${target} is live again` })
        return yield* TrainStore.run(host.db, run.id)
      } finally {
        controller.abort()
      }
    }
    if (run.kind === "test") {
      const target = run.testTarget
      if (target === undefined) return yield* fail("it names nothing to test")
      if (target !== BASE_TARGET && target !== plan.adapter)
        return yield* fail(`${target} is no longer ${who.name}'s adapter, so testing it would not measure what is served`)
      const testModel = testModelOf(pipeline, plan, target)
      if (testModel === "") return yield* fail(`${who.name} has no served model to test`)
      try {
        const folder = path.join(host.folder, who.slug)
        Directory.ensureSync(folder)
        const context = { operatorName: who.operatorName, agentName: who.name, now: host.now() }
        const values: Record<string, string> = {
          ...valuesOf(pipeline),
          MODEL: pipeline.model,
          SSH: sshCommand(host.folder),
          AGENT_ID: run.agent,
          AGENT_NAME: who.name,
          AGENT_SLUG: who.slug,
          RUN_ID: run.id,
          RUN_KIND: run.kind,
          TEST_TARGET: target,
          TEST_MODEL: testModel,
          OPERATOR_NAME: who.operatorName,
        }
        log(`testing ${target === BASE_TARGET ? `the base model ${testModel}` : `adapter ${target} (${testModel})`}\n`)
        const passed = yield* stepsFor(values, context, folder).step("test")
        yield* flush()
        if (!passed) return yield* fail(failure === undefined ? "the test step failed" : `the test step failed. ${failure}`)
        const measured = yield* TrainStore.run(host.db, run.id)
        if (measured?.score === undefined) return yield* fail('the test step ended without a {"event":"score"} line, so nothing was measured')
        const base = target === BASE_TARGET ? measured : yield* lastTest(host.db, run.agent, pipeline.model, BASE_TARGET)
        yield* TrainStore.update(host.db, run.id, {
          state: "succeeded",
          step: "done",
          progress: 1,
          finished: host.now(),
          message:
            target === BASE_TARGET
              ? `the base model scored ${scoreText(measured)}`
              : `${target} scored ${scoreText(measured)}${base === undefined ? "" : `; the base model scored ${scoreText(base)}`}`,
        })
        if (target === BASE_TARGET && plan.adapter !== undefined) yield* begin(host, { agent: run.agent, kind: "test" })
        return yield* TrainStore.run(host.db, run.id)
      } finally {
        controller.abort()
      }
    }
    const chosen = plan.datasetFile
    if (chosen === undefined)
      return yield* fail(`no dataset file is chosen for ${who.name}, so there is nothing to train on; pick one in the Train tab`)
    const read = yield* Effect.promise(() => TrainPersona.readExpanded(chosen, { agentName: who.name, userName: who.operatorName }))
    if (!read.ok) return yield* fail(`nothing was trained: ${read.error}`)
    log(`dataset: ${read.examples.length} example(s) from ${chosen}\n`)
    const folder = path.join(host.folder, who.slug)
    Directory.ensureSync(folder)
    const dataset = path.join(folder, `${run.id}.jsonl`)
    const mixed = Dataset.mixedWithoutThinking(read.examples, plan.noThinkShare ?? Dataset.NO_THINK_SHARE)
    if (mixed.added > 0) log(`plus ${mixed.added} copies without thinking, so ${plan.noThinkShare ?? Dataset.NO_THINK_SHARE}% of the set also answers with thinking off
`)
    writeFileSync(dataset, Dataset.jsonl(mixed.examples), "utf8")
    const adapter = `${who.slug}-${run.id.replace(/^tr_/, "").replaceAll("_", "-")}`
    const epochs = epochsOf(pipeline, plan, run)
    if (run.continues !== undefined) log(`continuing ${run.continues} for ${epochs} more epoch(s)\n`)
    yield* TrainStore.update(host.db, run.id, { dataset, examples: mixed.examples.length, adapter, epochs, progress: PROGRESS_SPAN.dataset[1] })
    yield* flush()
    if (yield* checkCancel) {
      yield* TrainStore.update(host.db, run.id, { state: "cancelled", message: "cancelled before anything was sent to the box; nothing was changed", finished: host.now() })
      return yield* TrainStore.run(host.db, run.id)
    }
    const values: Record<string, string> = {
      ...valuesOf(pipeline),
      MODEL: pipeline.model,
      SSH: sshCommand(host.folder),
      AGENT_ID: run.agent,
      AGENT_NAME: who.name,
      AGENT_SLUG: who.slug,
      RUN_ID: run.id,
      RUN_KIND: run.kind,
      DATASET: dataset.replaceAll("\\", "/"),
      DATASET_NAME: path.basename(dataset),
      ADAPTER: adapter,
      PREVIOUS_ADAPTER: previous ?? "",
      INIT_ADAPTER: run.continues ?? "",
      EPOCHS: String(epochs),
      ERASE_IDENTITY: plan.eraseIdentity === true ? String(numberValue(pipeline, "IDENTITY_STRENGTH", 1)) : "0",
      UNLEARN: unlearnValue(plan),
      OUTCOME: outcomeValue(read.words),
      LR: String(numberValue(pipeline, "LR", 1e-4)),
      TRAIN_MODE: "file",
      OPERATOR_NAME: who.operatorName,
    }
    const budget = TrainMemory.budgetOf(values)
    if (budget !== undefined) {
      const fit = TrainMemory.fitOf(mixed.examples, budget)
      values["MAX_TOKENS"] = String(fit.fitTokens)
      if (fit.over > 0) log(`${fit.over} conversations over about ${fit.fitTokens} tokens will be shortened from the end to fit ${budget.gpuGb} GB\n`)
    }
    const context = { operatorName: who.operatorName, agentName: who.name, now: host.now() }
    const servedModel = (yield* Effect.promise(() => Template.render(servedModelOf(pipeline), { context, values }))).text
    values["SERVED_MODEL"] = servedModel
    const { step, serving } = stepsFor(values, context, folder)
    const restore = (why: string) =>
      Effect.gen(function* () {
        const back = pipeline.steps.rollback === undefined || (yield* serving("rollback", ROLLBACK_TRIES))
        const unserved = back ? "" : `; the previous adapter could not be served again after ${ROLLBACK_TRIES} tries, so the colleague has no model until it is`
        yield* flush()
        yield* TrainStore.update(host.db, run.id, {
          state: controller.signal.aborted ? "cancelled" : "failed",
          message: (controller.signal.aborted ? "cancelled; the previous adapter stays" : failure === undefined ? why : `${why}. ${failure}`) + unserved,
          finished: host.now(),
        })
        return yield* TrainStore.run(host.db, run.id)
      })
    if (!(yield* step("prepare"))) return yield* fail(failure === undefined ? "the prepare step failed; nothing was changed" : `the prepare step failed; nothing was changed. ${failure}`)
    if (!(yield* step("sleep"))) return yield* restore("the sleep step failed")
    if (!(yield* step("train"))) return yield* restore("training failed; the previous adapter stays")
    if (!(yield* serving("wake", WAKE_TRIES))) {
      const back = pipeline.steps.rollback === undefined || (yield* serving("rollback", ROLLBACK_TRIES))
      const live =
        previous === undefined
          ? "the colleague has no adapter live"
          : back
            ? `${previous} stays live`
            : `${previous} could not be served again after ${ROLLBACK_TRIES} tries, so the colleague has no model until it is`
      yield* flush()
      yield* TrainStore.update(host.db, run.id, {
        state: "succeeded",
        step: "done",
        progress: 1,
        finished: host.now(),
        message: `${adapter} is trained and kept, but it did not start serving, so ${live}. Load it from the earlier adapters to try again`,
      })
      return yield* TrainStore.run(host.db, run.id)
    }
    const forked = plan.hold === true && previous !== undefined
    const stableBack = forked ? yield* serving("rollback", ROLLBACK_TRIES) : true
    if (!forked && servedModel !== "") yield* host.switchModel(run.agent, servedModel, pipeline.model, read.words)
    const current = (yield* TrainStore.plan(host.db, run.agent)) ?? plan
    yield* TrainStore.savePlan(
      host.db,
      {
        ...current,
        ...(forked ? { candidate: adapter } : { adapter }),
        ...(servedModel === "" ? {} : { servedModel }),
        datasetHash: hashOf(read.source),
      },
      host.now(),
    )
    const done = forked
      ? `${adapter} is trained and kept as a candidate; the stable ${previous} stays live until one is promoted` +
        (stableBack ? "" : `, but ${previous} could not be served again after ${ROLLBACK_TRIES} tries, so the colleague has no model until it is`)
      : run.continues === undefined
        ? `${adapter} is live, trained on ${chosen}`
        : `${adapter} is live: ${run.continues} trained ${epochs} more epoch(s) on ${chosen}`
    yield* flush()
    yield* TrainStore.update(host.db, run.id, { state: "succeeded", step: "done", progress: 1, finished: host.now(), message: done })
    return yield* TrainStore.run(host.db, run.id)
  }).pipe(
    Effect.scoped,
    Effect.catchCause((cause) =>
      TrainStore.update(host.db, runID, { state: "failed", message: `the run broke: ${String(cause).slice(0, 300)}`, finished: host.now() }).pipe(
        Effect.andThen(TrainStore.run(host.db, runID)),
      ),
    ),
  )

export interface TrainerEvent {
  readonly progress?: number
  readonly loss?: number
  readonly validationLoss?: number
}

const finite = (raw: unknown): number | undefined => (typeof raw === "number" && Number.isFinite(raw) ? raw : undefined)

export const failureOf = (line: string): string | undefined => {
  const text = line.trim()
  if (!text.startsWith("{")) return undefined
  try {
    const parsed = JSON.parse(text) as { event?: unknown; detail?: unknown; error?: unknown }
    if (parsed.event !== "failed") return undefined
    const said = typeof parsed.detail === "string" ? parsed.detail : typeof parsed.error === "string" ? parsed.error : ""
    return said.trim() === "" ? "failed without a reason" : said.trim()
  } catch {
    return undefined
  }
}

export const progressOf = (line: string): TrainerEvent | undefined => {
  const text = line.trim()
  if (!text.startsWith("{")) {
    const plain = /^PROGRESS\s+([0-9.]+)/i.exec(text)
    return plain === null ? undefined : { progress: Number(plain[1]) }
  }
  let parsed: { event?: unknown; progress?: unknown; loss?: unknown; validation_loss?: unknown }
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  const loss = finite(parsed.loss)
  if (parsed.event === "saved") {
    const validationLoss = finite(parsed.validation_loss)
    if (loss === undefined && validationLoss === undefined) return undefined
    return { ...(loss === undefined ? {} : { loss }), ...(validationLoss === undefined ? {} : { validationLoss }) }
  }
  if (parsed.event === "held-out") return loss === undefined ? undefined : { validationLoss: loss }
  const progress = finite(parsed.progress)
  if (progress === undefined) return undefined
  return { progress, ...(loss === undefined ? {} : { loss }) }
}

export const due = (plan: TrainStore.Plan, now: number): string | undefined => {
  if (!plan.enabled || plan.sleepAt === undefined) return undefined
  const match = /^(\d{1,2}):(\d{2})$/.exec(plan.sleepAt)
  if (match === null || Number(match[1]) > 23 || Number(match[2]) > 59) return undefined
  const date = new Date(now)
  for (const back of [0, 1]) {
    const at = new Date(date.getFullYear(), date.getMonth(), date.getDate() - back, Number(match[1]), Number(match[2])).getTime()
    if (now < at || now - at >= SLEEP_WINDOW_MS) continue
    const night = DiaryWords.dayAt(at)
    return plan.lastSleepDay === night ? undefined : night
  }
  return undefined
}
