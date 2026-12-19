export * as TrainTool from "./train"

import { hostPath } from "../util/host-path"
import { Directory } from "../util/directory"
import { copyFileSync, rmSync } from "node:fs"
import path from "node:path"
import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { AgentV2 } from "../agent"
import { makeLocationNode } from "../effect/app-node"
import * as GenomeLink from "../genome/link"
import { RUN_VALUES, STEPS, STEP_ABOUT, mark } from "../train/pipeline"
import { Service as Train, node as TrainNode } from "../train/service"
import * as TrainStore from "../train/store"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "train"

const Agent = Schema.String.pipe(Schema.optional)

export const Input = Schema.Union([
  Schema.Struct({ op: Schema.Literals(["status", "guide"]) }),
  Schema.Struct({ op: Schema.Literal("genome_check"), folder: Schema.String }),
  Schema.Struct({ op: Schema.Literal("pipeline_get"), model: Schema.String }),
  Schema.Struct({ op: Schema.Literal("pipeline_set"), model: Schema.String, definition: Schema.Unknown }),
  Schema.Struct({
    op: Schema.Literal("pipeline_from_template"),
    model: Schema.String,
    template: Schema.String,
    values: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  }),
  Schema.Struct({ op: Schema.Literal("pipeline_remove"), model: Schema.String }),
  Schema.Struct({ op: Schema.Literal("pipeline_check"), model: Schema.String }),
  Schema.Struct({ op: Schema.Literal("pipeline_box"), model: Schema.String, step: Schema.Literals(["install", "stop", "serve"]) }),
  Schema.Struct({ op: Schema.Literal("pipeline_discover"), host: Schema.String }),
  Schema.Struct({
    op: Schema.Literal("plan_set"),
    agent: Agent,
    model: Schema.optional(Schema.String),
    sleepAt: Schema.optional(Schema.NullOr(Schema.String)),
    enabled: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({ op: Schema.Literal("plan_remove"), agent: Agent }),
  Schema.Struct({
    op: Schema.Literal("run"),
    agent: Agent,
    kind: Schema.Literals(["priming", "nightly"]),
  }),
  Schema.Struct({ op: Schema.Literal("run_get"), runId: Schema.String }),
  Schema.Struct({ op: Schema.Literal("cancel"), runId: Schema.String }),
  Schema.Struct({ op: Schema.Literal("lora"), agent: Agent }),
  Schema.Struct({ op: Schema.Literal("lora_save"), agent: Schema.String, adapter: Schema.optional(Schema.String), file: Schema.String }),
  Schema.Struct({ op: Schema.Literal("lora_load"), agent: Schema.String, file: Schema.optional(Schema.String), adapter: Schema.optional(Schema.String) }),
  Schema.Struct({
    op: Schema.Literal("lever"),
    agent: Agent,
    lever: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("use"), adapter: Schema.String }),
      Schema.Struct({ kind: Schema.Literal("promote") }),
      Schema.Struct({ kind: Schema.Literal("bake"), adapter: Schema.optional(Schema.String) }),
      Schema.Struct({ kind: Schema.Literal("reset") }),
      Schema.Struct({ kind: Schema.Literal("base") }),
      Schema.Struct({ kind: Schema.Literal("lora") }),
      Schema.Struct({ kind: Schema.Literal("undo") }),
      Schema.Struct({ kind: Schema.Literals(["fork", "training", "selfAccess"]), on: Schema.Boolean }),
    ]),
  }),
])
export const Output = Schema.String

export const description =
  "LoRA sleep training of your own model from your genome: sections of conversations (identity, skills, opinions, memories) linked into an epoch. " +
  "Trainable model: model with pipeline (GPU box shell steps: install, check, stop, serve, prepare, sleep, train, wake, verify, rollback, bake). " +
  "Plan: trainable model plus nightly sleep time; run: one training. " +
  "Ops: status (models, health, plans, runs, templates); guide (pipeline how-to); " +
  "genome_check (does genome at absolute folder link: run after every gene edit; names first mistake, or counts conversations per gene); pipeline_get, pipeline_set, pipeline_from_template, pipeline_remove; " +
  "pipeline_check (box ready); pipeline_box (install files on box, stop, serve); pipeline_discover (read box's pipeline by ssh host); " +
  "plan_set (model: trainable model); plan_remove; run (priming first, then nightly); run_get; cancel; " +
  "lora (colleague's live adapter, candidate, fallback, all adapters); lever; " +
  "lora_save (colleague's adapter, default live, plus its training set to a .nova-lora.zip at absolute file); " +
  "lora_load (onto colleague: a .nova-lora.zip file, or adapter another colleague trained on same base model; copied, made live, previous kept for undo). " +
  "Levers: use (serve earlier adapter), promote (forked candidate live), bake (adapter permanent, if pipeline can), " +
  "reset (pre-LoRA model, training paused), base (base model, training continues), lora (own LoRA again), " +
  "undo (bad training live: serve previous adapter, or base after first training; training paused), " +
  "fork (stable adapter live, nights train candidates), training (on/off), selfAccess (colleague may manage own training). " +
  "You manage own training unless superior revoked it, and that of officers below you; lora_save and lora_load never on your own LoRA; only Nova sets up, removes, installs, stops or serves pipelines (they run commands on this computer). " +
  "#<OPERATOR_NAME> manages trainable models in Settings > Models, colleague training and genome in its Genome tab"

export const metadata = { description, input: Input, output: Output, sideEffect: "external-unknown" } as const

const failure = (message: string) => new ToolFailure({ message })

export const GUIDE = [
  "A pipeline belongs to one model, its trainable model, named provider/model. It is JSON: {about, setup, steps, values, servedModel, stepMinutes}; " +
    "setup tells whoever prepares the GPU box what it needs.",
  `steps maps each of ${STEPS.join(", ")} to a shell command; only train is required. What each does:`,
  ...STEPS.map((step) => `- ${step}: ${STEP_ABOUT[step]}`),
  "Commands are NCM templates run on the instance host (reach the GPU box with ssh). They can use these values:",
  ...Object.entries(RUN_VALUES).map(([value, about]) => `- ${mark(value)}: ${about}`),
  "and every key in values.",
  "values holds your own UPPER_SNAKE_CASE settings, for example HOST, BASE, PORT.",
  `servedModel is the provider/model to switch you to once verify passes; empty means the trainable model's provider with ${mark("AGENT_SLUG")}, e.g. 192.168.1.105:8010/${mark("AGENT_SLUG")}.`,
  "install, check, stop and serve act on the GPU box without a colleague: they see the values plus MODEL, BOX_DIR and MANIFEST. " +
    "install should copy BOX_DIR (which holds pipeline.json) to ~/train/rig on the box, so pipeline_discover finds it there later.",
  'A step reports progress by printing JSON lines like {"event":"progress","progress":0.42,"loss":1.3}; a non-zero exit fails the step. ' +
    "If train, wake or verify fails, is cancelled or runs out of time, rollback runs and you keep your previous adapter. " +
    "Ending a step ends only the command on this computer: whatever it started on another machine (a trainer behind ssh) keeps running, " +
    "so rollback, wake and train must first stop leftover work there.",
  "You learn from your genome: a folder of genes, one file per section (identity, skills, opinions, memories), that NovaClaw links into an epoch, " +
    "the chat JSONL ({\"messages\":[...]}) the train step reads from " + mark("EPOCH_FILE") + ". Sections that are off are left out.",
].join("\n")

export const genomeChecked = (folder: string, linked: GenomeLink.Result): string =>
  linked.ok
    ? [
        `${folder} links: ${linked.examples.length} conversations.`,
        ...linked.sections.map((section) => `- ${section.id}: ${section.on ? `${section.conversations} written, ${section.linked} train` : "off"}`),
        ...linked.warnings.map((warning) => `${warning.level}: ${warning.text}`),
      ].join("\n")
    : `This genome does not link, so it cannot train. Fix this and check again: ${linked.error}`

const runLine = (run: TrainStore.Run): string =>
  `${run.id} ${run.kind} ${run.state}${run.step ? ` at ${run.step}` : ""}${run.progress === undefined ? "" : ` ${Math.round(run.progress * 100)}%`}` +
  `${run.loss === undefined ? "" : ` loss ${run.loss.toFixed(3)}`}${run.adapter ? ` adapter ${run.adapter}` : ""}${run.message ? ` - ${run.message}` : ""}`

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const train = yield* Train
    const roster = yield* AgentV2.Service

    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            execute: (input, context) =>
              Effect.gen(function* () {
                if (input.op === "guide") return GUIDE
                if (input.op === "genome_check") {
                  if (!path.isAbsolute(input.folder)) return yield* failure(`Give folder as an absolute path: ${input.folder}`)
                  const linked = yield* Effect.promise(() => GenomeLink.linkFile(hostPath(input.folder), { now: Date.now() }))
                  return linked.ok ? genomeChecked(input.folder, linked) : yield* failure(genomeChecked(input.folder, linked))
                }
                const status = yield* train.status()
                if (input.op === "status") {
                  return [
                    "Trainable models:",
                    ...(status.pipelines.length === 0
                      ? ["- none yet"]
                      : status.pipelines.map(
                          (item) =>
                            `- ${item.pipeline.model}: ${item.health === undefined ? "never checked" : item.health.alive ? "ready" : "not ready"}` +
                            `${item.health === undefined ? "" : ` (${item.health.detail.split("\n").join("; ").slice(0, 300)})`}`,
                        )),
                    `Pipeline templates: ${train.templates().map((item) => `${item.id} (${item.title})`).join(", ")}`,
                    "Plans:",
                    ...(status.plans.length === 0
                      ? ["- none"]
                      : status.plans.map(
                          (plan) =>
                            `- ${plan.agentName} (${plan.agent}): trains on ${plan.model}, sleeps at ${plan.sleepAt ?? "no set time"}, ` +
                            `adapter ${plan.adapter ?? "none yet"}${plan.enabled ? "" : ", paused"}`,
                        )),
                    ...(status.active === undefined ? [] : [`Running now: ${runLine(status.active)}`]),
                    "Recent runs:",
                    ...(status.recent.length === 0 ? ["- none"] : status.recent.slice(0, 5).map((run) => `- ${runLine(run)}`)),
                  ].join("\n")
                }
                const self = String(context.agent)
                const agentOf = (written: string | undefined, granting = false) =>
                  Effect.gen(function* () {
                    const colleagues = yield* roster.all()
                    const target = written === undefined ? self : AgentV2.idOf(colleagues, written)
                    if (target === self && self !== AgentV2.NOVA_ID) {
                      if (granting) return yield* failure("Nothing changed: whether you may manage your own training is your superior's to say.")
                      const plan = status.plans.find((item) => item.agent === self)
                      if (plan?.selfAccess === false)
                        return yield* failure("Nothing changed: your superior took away your access to your own training; ask them, or the operator.")
                      return target
                    }
                    if (self !== AgentV2.NOVA_ID && !AgentV2.governs(self, target, colleagues))
                      return yield* failure("Nothing changed: you may train only yourself and officers below you.")
                    return target
                  })
                const novaOnly = (what: string) =>
                  self === AgentV2.NOVA_ID ? Effect.void : failure(`Nothing changed: only Nova ${what}, because a pipeline's steps run commands on this computer.`)
                switch (input.op) {
                  case "pipeline_get": {
                    const found = status.pipelines.find((item) => item.pipeline.model === input.model)
                    return found === undefined ? yield* failure(`${input.model} has no training pipeline.`) : JSON.stringify(found, null, 2)
                  }
                  case "pipeline_set": {
                    yield* novaOnly("sets up pipelines")
                    const definition = typeof input.definition === "string" ? JSON.parse(input.definition) : input.definition
                    const parsed = yield* train.savePipeline(input.model, definition)
                    return parsed.ok ? `${input.model} is now a trainable model.` : yield* failure(`Pipeline not saved: ${parsed.error}`)
                  }
                  case "pipeline_from_template": {
                    yield* novaOnly("sets up pipelines")
                    const parsed = yield* train.fromTemplate({ template: input.template, model: input.model, ...(input.values === undefined ? {} : { values: input.values }) })
                    return parsed.ok
                      ? `${input.model} is now a trainable model from the ${input.template} template. Next: pipeline_box install, then pipeline_check.`
                      : yield* failure(`Pipeline not saved: ${parsed.error}`)
                  }
                  case "pipeline_check": {
                    const health = yield* train.check(input.model)
                    if (health === undefined) return yield* failure(`${input.model} has no training pipeline.`)
                    return `${input.model} is ${health.alive ? "ready" : "not ready"}.\n${health.detail}`
                  }
                  case "pipeline_box": {
                    yield* novaOnly(`${input.step === "install" ? "installs" : input.step === "stop" ? "stops" : "serves"} pipelines`)
                    const done = yield* train.box(input.model, input.step)
                    const output = done.lines.slice(-40).join("\n")
                    return done.ok ? `${input.step} done.\n${output}` : yield* failure(`${input.step} failed.\n${output}`)
                  }
                  case "pipeline_discover": {
                    yield* novaOnly("discovers pipelines")
                    const found = yield* train.discover(input.host)
                    if (!found.ok) return yield* failure(found.error)
                    return `Found the pipeline of ${found.pipeline.model} on ${input.host}. Save it with pipeline_set (model ${found.pipeline.model}) after the model is in the model list:\n${JSON.stringify(found, null, 2)}`
                  }
                  case "pipeline_remove": {
                    yield* novaOnly("removes pipelines")
                    const removed = yield* train.removePipeline(input.model)
                    if (!removed.ok) return yield* failure(`Nothing changed: ${removed.error}`)
                    return removed.removed ? `${input.model} is no longer trainable.` : yield* failure(`${input.model} has no training pipeline.`)
                  }
                  case "plan_set": {
                    const agent = yield* agentOf(input.agent)
                    const planned = yield* train.setPlan(agent, {
                      ...(input.model === undefined ? {} : { model: input.model }),
                      ...(input.sleepAt === undefined ? {} : { sleepAt: input.sleepAt }),
                      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
                    })
                    if (!planned.ok) return yield* failure(`Plan not saved: ${planned.error}`)
                    return `Plan saved for ${agent}: trains on ${planned.plan.model}, sleeps at ${planned.plan.sleepAt ?? "no set time"}.`
                  }
                  case "plan_remove": {
                    const agent = yield* agentOf(input.agent)
                    yield* train.removePlan(agent)
                    return `Plan removed for ${agent}.`
                  }
                  case "run": {
                    const agent = yield* agentOf(input.agent)
                    const begun = yield* train.start({ agent, kind: input.kind })
                    if ("refused" in begun) return yield* failure(begun.refused)
                    return `Run ${begun.run.id} queued: ${input.kind} for ${agent}. It starts within seconds when no other run is going; follow it with run_get.`
                  }
                  case "run_get": {
                    const run = yield* train.run(input.runId)
                    if (run === undefined) return yield* failure(`No run ${input.runId}.`)
                    yield* agentOf(run.agent)
                    return `${runLine(run)}\n--- last log lines ---\n${run.log.split("\n").slice(-30).join("\n")}`
                  }
                  case "cancel": {
                    const run = yield* train.run(input.runId)
                    if (run === undefined) return yield* failure(`No run ${input.runId}.`)
                    yield* agentOf(run.agent)
                    return (yield* train.cancel(input.runId)) ? `${input.runId} is stopping; a running step is ended and rolled back.` : yield* failure(`${input.runId} is not queued or running.`)
                  }
                  case "lora": {
                    const agent = yield* agentOf(input.agent)
                    const lora = yield* train.lora(agent)
                    if (lora === undefined) return yield* failure(`${agent} has no training plan, so no LoRA model.`)
                    return [
                      `${agent}: ${lora.onLora ? `on its LoRA model ${lora.servedModel}` : lora.servedModel === undefined ? "no LoRA model yet" : `not on its LoRA model (${lora.servedModel})`}`,
                      `live adapter: ${lora.live ?? "none"}${lora.candidate === undefined ? "" : `; candidate waiting: ${lora.candidate}`}${lora.baked === undefined ? "" : `; made permanent: ${lora.baked}`}`,
                      `model from before the LoRA: ${lora.fallback ?? "not recorded"}`,
                      `sleep training ${lora.training ? "on" : "paused"}; ${lora.forked ? "forked (nights train candidates)" : "not forked"}; ${lora.selfAccess ? "may manage its own training" : "may not manage its own training"}`,
                      `restore ${lora.canRestore ? "possible" : "impossible (the pipeline has no rollback step)"}; bake ${lora.canBake ? "possible" : "impossible (the pipeline has no bake step)"}`,
                      "adapters, newest first:",
                      ...(lora.adapters.length === 0 ? ["- none yet"] : lora.adapters.map((adapter) => `- ${adapter.name}`)),
                    ].join("\n")
                  }
                  case "lora_save":
                  case "lora_load": {
                    const agent = yield* agentOf(input.agent)
                    const file = input.file === undefined ? undefined : hostPath(input.file)
                    if (agent === self) return yield* failure("Nothing changed: a colleague does not save or load its own LoRA; ask your superior or the operator.")
                    if (input.op === "lora_save") {
                      if (file === undefined || !path.isAbsolute(file)) return yield* failure(`Give file as an absolute path: ${file}`)
                      const adapter = input.adapter ?? (yield* train.lora(agent))?.live
                      if (adapter === undefined) return yield* failure(`${agent} has no live adapter; name one with adapter.`)
                      const exported = yield* train.exportLora(agent, adapter)
                      if (!exported.ok) return yield* failure(`Not saved: ${exported.error}`)
                      try {
                        Directory.ensureSync(path.dirname(file))
                        copyFileSync(exported.file, file)
                      } catch (error) {
                        return yield* failure(`Not saved: could not write ${file}: ${error instanceof Error ? error.message : String(error)}`)
                      } finally {
                        rmSync(exported.file, { force: true })
                      }
                      return `${agent}'s ${adapter} and its training set are saved to ${file}.`
                    }
                    if ((file === undefined) === (input.adapter === undefined)) return yield* failure("Give exactly one of file (a .nova-lora.zip) or adapter (another colleague's adapter).")
                    if (file !== undefined && !path.isAbsolute(file)) return yield* failure(`Give file as an absolute path: ${file}`)
                    const pulled = yield* train.loadLora(agent, file !== undefined ? { kind: "file", file: file } : { kind: "adapter", adapter: input.adapter! })
                    if (!pulled.ok) return yield* failure(`Nothing changed: ${pulled.error}`)
                    return pulled.run === undefined ? `${agent}: ${pulled.message}.` : `${agent}: ${pulled.message}; run ${pulled.run.id} is queued, follow it with run_get.`
                  }
                  case "lever": {
                    const agent = yield* agentOf(input.agent, input.lever.kind === "selfAccess")
                    const pulled = yield* train.lever(agent, input.lever)
                    if (!pulled.ok) return yield* failure(`Nothing changed: ${pulled.error}`)
                    return pulled.run === undefined ? `${agent}: ${pulled.message}.` : `${agent}: ${pulled.message}; run ${pulled.run.id} is queued, follow it with run_get.`
                  }
                }
              }),
          }),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/train",
  layer,
  deps: [ToolRegistry.node, AgentV2.node, TrainNode],
})
