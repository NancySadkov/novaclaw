import { Directory } from "../util/directory"
import { writeFileSync } from "node:fs"
import path from "node:path"
import { Duration, Effect, Fiber } from "effect"
import type { Database } from "../database/database"
import * as DiaryWords from "../diary/words"
import { Template } from "../template"
import * as GenomeConversation from "../genome/conversation"
import { GeneMap } from "../genome/gene-map"
import * as Genome from "../genome/genome"
import * as GenomeLink from "../genome/link"
import { type Pipeline, type Step, mark, minutesFor, servedModelOf } from "./pipeline"
import * as TrainStore from "./store"
import { Visceral } from "../visceral"
import { sshCommand } from "./box"
import { TrainMemory } from "./memory"
import { valuesOf } from "./templates"

type Db = Database.Interface["db"]

export interface Who extends TrainStore.Identity {
  readonly slug: string
  readonly model?: string
}

export interface Exec {
  readonly command: string
  readonly cwd: string
  readonly timeoutMs: number
  readonly onLine: (line: string) => void
  readonly signal: AbortSignal
  readonly stallMs?: number
  readonly showsProgress?: (line: string) => boolean
}

export interface Host {
  readonly db: Db
  readonly folder: string
  readonly now: () => number
  readonly who: (agent: string) => Effect.Effect<Who | undefined>
  readonly realNow: () => number
  readonly switchModel: (agent: string, servedModel: string, baseModel: string, words?: Visceral.Words) => Effect.Effect<void>
  readonly install: (pipeline: Pipeline) => Effect.Effect<{ readonly ok: boolean; readonly lines: readonly string[] }>
  readonly exec: (input: Exec) => Promise<{ readonly exitCode: number | null; readonly timedOut: boolean }>
}

export interface Start {
  readonly agent: string
  readonly kind: TrainStore.Kind
  readonly adapter?: string
  readonly epochs?: number
}

export const EPOCHS_MAX = Genome.EPOCHS_RANGE[1]

export const epochsOf = (train: Genome.Train, run?: Pick<TrainStore.Run, "epochs">): number => run?.epochs ?? train.epochs

export type Begun = { readonly run: TrainStore.Run } | { readonly refused: string }

export const SLEEP_WINDOW_MS = 6 * 3_600_000
export const LIVE_PUBLISH_SECONDS = 5

export const CANCEL_POLL_SECONDS = 3
export const STALL_MINUTES = 30
const UNSENT_STEPS: readonly string[] = ["epoch", "prepare", "sleep"]
export const LINK_LOST_EXIT = 255
export const RELINK_SECONDS = 30
export const RELINK_MAX_SECONDS = 300

const pad = (value: number) => String(value).padStart(2, "0")

export const stampOf = (at: number): string => {
  const date = new Date(at)
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

const numberValue = (pipeline: Pipeline, name: string, fallback: number): number => {
  const parsed = Number(valuesOf(pipeline)[name])
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

const PROGRESS_SPAN: Readonly<Record<Step | "epoch", readonly [number, number]>> = {
  epoch: [0, 0.1],
  prepare: [0.1, 0.12],
  sleep: [0.12, 0.14],
  train: [0.14, 0.9],
  wake: [0.9, 0.99],
  rollback: [0.99, 1],
  abort: [0, 1],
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
  ERASE_IDENTITY: { wanted: (train: Genome.Train) => train.erase_identity, lost: "the base identity cannot be erased" },
  UNLEARN: { wanted: (train: Genome.Train) => train.unlearn.length > 0, lost: "the chosen phrases cannot be unlearned" },
} as const

export const optedRefusal = (pipeline: Pipeline, train: Genome.Train): string | undefined => {
  const missing = Object.entries(OPTED_VALUES).find(([name, option]) => option.wanted(train) && !(pipeline.steps.train ?? "").includes(mark(name)))
  if (missing === undefined) return undefined
  const [name, option] = missing
  return `the train step of ${pipeline.model} does not pass ${mark(name)} to the GPU box, so ${option.lost}; add ${name}=${mark(name)} to that step in Settings, Models, or install the pipeline again from its template, or turn the option off in the genome's Training settings`
}

export const outcomeValue = (words: Visceral.Words): string =>
  Buffer.from(JSON.stringify({ pattern: Visceral.outcomePattern(words), words: [...words.done, ...words.nothing, ...words.failed] }), "utf8").toString("base64url")

export const outcomeRefusal = (pipeline: Pipeline): string | undefined =>
  (pipeline.steps.train ?? "").includes(mark("OUTCOME"))
    ? undefined
    : `the train step of ${pipeline.model} does not pass ${mark("OUTCOME")} to the GPU box, so NovaClaw's own words after a visceral could be learned as the colleague's; add OUTCOME=${mark("OUTCOME")} to that step in Settings, Models, or install the pipeline again from its template`

export const unlearnValue = (train: Genome.Train): string =>
  train.unlearn.length > 0 ? Buffer.from(JSON.stringify(train.unlearn), "utf8").toString("base64url") : ""

export const begin = (host: Pick<Host, "db" | "now">, input: Start): Effect.Effect<Begun> =>
  Effect.gen(function* () {
    const plan = yield* TrainStore.plan(host.db, input.agent)
    if (plan === undefined) return { refused: `${input.agent} has no training plan; set one with the train tool first` }
    const pipeline = yield* TrainStore.pipeline(host.db, plan.model)
    if (pipeline === undefined) return { refused: `${plan.model} has no training pipeline; add one in Settings, Models, as a trainable model` }
    const open = yield* TrainStore.open(host.db, input.agent)
    if (open !== undefined) return { refused: `run ${open.id} for ${input.agent} is already ${open.state}` }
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
      if (plan.genomeFile === undefined) return { refused: `${input.agent} has no genome chosen; pick one in the Genome tab first` }
      const file = plan.genomeFile
      const linked = yield* Effect.promise(() => GenomeLink.linkFile(file, { now: host.now() }))
      if (!linked.ok) return { refused: `the genome needs fixing before training: ${linked.error}` }
      const unpassed = optedRefusal(pipeline, linked.train) ?? outcomeRefusal(pipeline)
      if (unpassed !== undefined) return { refused: unpassed }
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

export type Night =
  | { readonly kind: "unchanged" }
  | { readonly kind: "begun"; readonly run: TrainStore.Run }
  | { readonly kind: "refused"; readonly run: TrainStore.Run }

export const scheduleNight = (host: Pick<Host, "db" | "now">, plan: TrainStore.Plan, night: string): Effect.Effect<Night> =>
  Effect.gen(function* () {
    yield* TrainStore.savePlan(host.db, { ...plan, lastSleepDay: night }, Date.now())
    if (plan.genomeFile !== undefined && plan.genomeHash !== undefined) {
      const file = plan.genomeFile
      const linked = yield* Effect.promise(() => GenomeLink.linkFile(file, { now: host.now() }))
      if (linked.ok && GenomeLink.fingerprintOf(linked) === plan.genomeHash) return { kind: "unchanged" as const }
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

export const WAKE_RETRY_SECONDS = 30
export const WAKE_TRIES = 2
export const ROLLBACK_TRIES = 5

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
    const resuming = run.attempt > 1 && TrainStore.carriesAdapter(run.kind) && run.epoch !== undefined && run.adapter !== undefined
    const boxStarted = resuming && run.step !== undefined && !UNSENT_STEPS.includes(run.step)
    yield* TrainStore.update(host.db, run.id, { state: "running", ...(resuming ? {} : { step: "epoch" }), ...(previous === undefined ? {} : { previousAdapter: previous }) })
    const controller = new AbortController()
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.sleep(Duration.seconds(CANCEL_POLL_SECONDS)).pipe(
          Effect.andThen(TrainStore.run(host.db, run.id)),
          Effect.tap((current) => Effect.sync(() => (current?.cancelRequested === true ? controller.abort() : undefined))),
        ),
      ),
    )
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
        const rendered = yield* Effect.promise(() => Template.render(template, { context, values, refuseUnknownNames: true }))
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
        const wallMs = minutesFor(pipeline, name) * 60_000
        const stallMs = STALL_MINUTES * 60_000
        const stalls = name === "train" || name === "test"
        const signal = name === "rollback" || name === "abort" ? new AbortController().signal : controller.signal
        let lastAlive = host.realNow()
        let progressed = false
        let relinkPause = numberValue(pipeline, "RELINK_SECONDS", RELINK_SECONDS)
        let result: { readonly exitCode: number | null; readonly timedOut: boolean }
        for (;;) {
          result = yield* Effect.promise(() =>
            host.exec({
              command: rendered.text,
              cwd: folder,
              timeoutMs: progressed ? stallMs : Math.max(1, wallMs - (host.realNow() - lastAlive)),
              ...(stalls ? { stallMs } : {}),
              showsProgress: (line) => progressOf(line)?.progress !== undefined,
              signal,
              onLine: (line) => {
                log(`${line}\n`)
                const failed = name === "rollback" || name === "abort" ? undefined : failureOf(line)
                if (failed !== undefined) {
                  failure = `${name}: ${failed}`
                  updates.push({ message: failure })
                }
                const scored = name === "test" ? scoreOf(line) : undefined
                if (scored !== undefined) updates.push({ score: scored.score, scoreOf: scored.of, ...(scored.benchmark === undefined ? {} : { benchmark: scored.benchmark }) })
                const event = progressOf(line)
                if (event?.progress !== undefined && stalls) {
                  progressed = true
                  lastAlive = host.realNow()
                }
                if (event !== undefined)
                  updates.push({
                    ...(event.progress === undefined ? {} : { progress: low + (high - low) * Math.min(1, Math.max(0, event.progress)) }),
                    ...(event.loss === undefined || name !== "train" ? {} : { loss: event.loss }),
                    ...(event.validationLoss === undefined || name !== "train" ? {} : { validationLoss: event.validationLoss }),
                  })
              },
            }),
          )
          const linkLost = result.exitCode === LINK_LOST_EXIT && !result.timedOut && !signal.aborted
          if (!linkLost || host.realNow() - lastAlive >= (progressed ? stallMs : wallMs)) break
          log(`[${name}] lost the connection to the GPU box, which keeps the step running on its own; connecting again in ${relinkPause} seconds\n`)
          yield* publish
          yield* Effect.sleep(Duration.seconds(relinkPause))
          relinkPause = Math.min(relinkPause * 2, RELINK_MAX_SECONDS)
          if (signal.aborted) break
        }
        yield* Fiber.interrupt(publisher)
        yield* publish
        const leftRunning = name !== "rollback" && name !== "abort" && (signal.aborted || result.timedOut)
        if (leftRunning && pipeline.steps.abort !== undefined) {
          const stopping = yield* Effect.promise(() => Template.render(pipeline.steps.abort!, { context, values: { ADAPTER: "", ...values }, refuseUnknownNames: true }))
          if (stopping.failure === undefined) {
            log(`[abort] ${stopping.text.split("\n")[0]!.slice(0, 300)}\n`)
            yield* Effect.promise(() =>
              host.exec({ command: stopping.text, cwd: folder, timeoutMs: minutesFor(pipeline, "abort") * 60_000, signal: new AbortController().signal, onLine: (line) => log(`${line}\n`) }),
            )
          } else log(`[abort] its template did not render: ${stopping.failure.message}\n`)
          yield* flush()
        }
        if (name !== "rollback" && controller.signal.aborted) {
          log(`[${name}] cancelled\n`)
          return false
        }
        if (result.timedOut) log(progressed ? `[${name}] reported no progress for ${STALL_MINUTES} minutes\n` : `[${name}] took longer than ${minutesFor(pipeline, name)} minutes\n`)
        else if (result.exitCode !== 0) log(`[${name}] exited with ${result.exitCode}\n`)
        if (name !== "rollback" && (result.timedOut || result.exitCode !== 0) && failure === undefined) {
          failure = result.timedOut
            ? progressed
              ? `${name}: reported no progress for ${STALL_MINUTES} minutes`
              : `${name}: took longer than ${minutesFor(pipeline, name)} minutes`
            : result.exitCode === LINK_LOST_EXIT
              ? `${name}: the GPU box could not be reached`
              : `${name}: exited with ${result.exitCode}`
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
        const servedModelRendered = yield* Effect.promise(() => Template.render(servedModelOf(pipeline), { context, values, refuseUnknownNames: true }))
        if (servedModelRendered.failure !== undefined) return yield* fail(`the served model name did not render: ${servedModelRendered.failure.message}`)
        const servedModel = servedModelRendered.text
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
    const chosen = plan.genomeFile
    if (chosen === undefined)
      return yield* fail(`no genome is chosen for ${who.name}, so there is nothing to train on; pick one in the Genome tab`)
    const read = yield* Effect.promise(() => GenomeLink.linkFile(chosen, { now: host.now() }))
    if (!read.ok) return yield* fail(`nothing was trained: ${read.error}`)
    log(`epoch: ${read.examples.length} conversation(s) linked from ${chosen}\n`)
    for (const section of read.sections) log(`  ${section.title}: ${section.on ? `${section.linked} of ${section.conversations}` : "off"}\n`)
    if (read.spliced > 0) log(`  spliced: ${read.spliced} task conversation(s) interrupted by an identity exchange\n`)
    if (read.duplicates > 0) log(`  ${read.duplicates} duplicate conversation(s) left out\n`)
    if (read.withoutThinking > 0) log(`  plus ${read.withoutThinking} copies without thinking, so ${read.noThink}% of the epoch also answers with thinking off\n`)
    for (const warning of read.warnings) log(`  ${warning.level}: ${warning.text}\n`)
    const folder = path.join(host.folder, who.slug)
    Directory.ensureSync(folder)
    const epoch = resuming ? run.epoch! : path.join(folder, `${run.id}.jsonl`)
    const geneMap = GeneMap.fileFor(epoch)
    const geneMapOf = (origins: readonly GeneMap.Origin[]) =>
      GeneMap.text(GeneMap.of({ genome: read.name, epoch: path.basename(epoch), sections: read.sections, origins }))
    if (!resuming) {
      writeFileSync(epoch, GenomeConversation.jsonl(read.examples), "utf8")
      writeFileSync(geneMap, geneMapOf(read.origins), "utf8")
    } else {
      try {
        writeFileSync(geneMap, geneMapOf([]), { encoding: "utf8", flag: "wx" })
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause
      }
    }
    const adapter = resuming ? run.adapter! : `${who.slug}-${run.id.replace(/^tr_/, "").replaceAll("_", "-")}`
    const epochs = epochsOf(read.train, run)
    if (resuming)
      log(`[resume] picking ${adapter} up at the ${run.step ?? "first"} step, with the epoch it started with${boxStarted ? "; the GPU box kept the step running on its own" : ""}\n`)
    if (run.continues !== undefined) log(`continuing ${run.continues} for ${epochs} more epoch(s)\n`)
    yield* TrainStore.update(host.db, run.id, {
      epoch,
      examples: resuming ? (run.examples ?? read.examples.length) : read.examples.length,
      adapter,
      epochs,
      ...(boxStarted ? {} : { progress: PROGRESS_SPAN.epoch[1] }),
    })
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
      EPOCH_FILE: epoch.replaceAll("\\", "/"),
      EPOCH_FILE_NAME: path.basename(epoch),
      GENE_MAP_FILE: geneMap.replaceAll("\\", "/"),
      GENE_MAP_FILE_NAME: path.basename(geneMap),
      ADAPTER: adapter,
      PREVIOUS_ADAPTER: previous ?? "",
      INIT_ADAPTER: run.continues ?? "",
      EPOCHS: String(epochs),
      ERASE_IDENTITY: read.train.erase_identity ? String(numberValue(pipeline, "IDENTITY_STRENGTH", 1)) : "0",
      UNLEARN: unlearnValue(read.train),
      OUTCOME: outcomeValue(read.words),
      LR: String(numberValue(pipeline, "LR", 1e-4)),
      TRAIN_MODE: "file",
      OPERATOR_NAME: who.operatorName,
    }
    const budget = TrainMemory.budgetOf(values)
    if (budget !== undefined) {
      const fit = TrainMemory.fitOf(read.examples, budget)
      values["MAX_TOKENS"] = String(fit.fitTokens)
      if (fit.over > 0) log(`${fit.over} conversations over about ${fit.fitTokens} tokens will be shortened from the end ${TrainMemory.shortenedBecause(fit)}\n`)
    }
    const context = { operatorName: who.operatorName, agentName: who.name, now: host.now() }
    const servedModelRendered = yield* Effect.promise(() => Template.render(servedModelOf(pipeline), { context, values, refuseUnknownNames: true }))
    if (servedModelRendered.failure !== undefined) return yield* fail(`the served model name did not render: ${servedModelRendered.failure.message}`)
    const servedModel = servedModelRendered.text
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
    if (!boxStarted && !(yield* step("prepare")))
      return yield* fail(failure === undefined ? "the prepare step failed; nothing was changed" : `the prepare step failed; nothing was changed. ${failure}`)
    if (!boxStarted && !(yield* step("sleep"))) return yield* restore("the sleep step failed")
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
        ...(resuming ? {} : { genomeHash: GenomeLink.fingerprintOf(read) }),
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
