import { Directory } from "../util/directory"
import { createReadStream, createWriteStream, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { Readable } from "node:stream"
import { pipeline as pipeStreams } from "node:stream/promises"
import path from "node:path"
import { and, asc, eq, gte, lte } from "drizzle-orm"
import { Context, Duration, Effect, Layer, Schedule } from "effect"
import { Log } from "@novaclaw/schema/log"
import { AgentV2 } from "../agent"
import { AgentConfigStore } from "../agent-config-store"
import { CatalogStore } from "../catalog-store"
import type { ConfigProvider } from "../config/provider"
import { ProviderV2 } from "../provider"
import { ConfigStoreWrite } from "../config-store-write"
import { Database } from "../database/database"
import { Diary } from "../diary"
import { makeGlobalNode } from "../effect/app-node"
import { Global } from "../global"
import { InstanceClock } from "../instance-clock"
import { SessionMessageTable, SessionTable } from "../session/sql"
import { SessionToolContent } from "../session/tool-content"
import type * as Dataset from "./dataset"
import * as DatasetText from "./dataset"
import * as DatasetCheck from "./dataset-check"
import { DatasetTemplate } from "./dataset-template"
import { exec, feed, stream as streamExec, type Streamed } from "./exec"
import * as TrainBox from "./box"
import { type BoxStep, type Parsed, type Pipeline, mark, minutesFor, parse, providerOf, servedModelOf } from "./pipeline"
import { LoraPackage } from "./lora-package"
import { TrainMemory } from "./memory"
import { TEMPLATES, template, valuesOf } from "./templates"
import * as TrainPersona from "./persona"
import * as TrainRun from "./run"
import * as TrainStore from "./store"
import { Visceral } from "../visceral"

export const RUNNER_TICK_SECONDS = 5
export const WRITER_TIMEOUT_MS = 15 * 60_000

export type PlanDataset = DatasetCheck.Check | { readonly error: string }

export interface Status {
  readonly pipelines: readonly TrainStore.Stored[]
  readonly plans: readonly (TrainStore.Plan & { readonly agentName: string; readonly datasetCheck?: PlanDataset })[]
  readonly active?: TrainStore.Run
  readonly queued: readonly TrainStore.Run[]
  readonly recent: readonly TrainStore.Run[]
}

export type Planned = { readonly ok: true; readonly plan: TrainStore.Plan } | { readonly ok: false; readonly error: string }

export interface PlanInput {
  readonly model?: string
  readonly sleepAt?: string | null
  readonly enabled?: boolean
  readonly identity?: TrainStore.PlanIdentity
  readonly memoryBudget?: number | null
  readonly noThinkShare?: number | null
  readonly epochs?: number | null
  readonly eraseIdentity?: boolean
  readonly testAfter?: boolean
  readonly unlearn?: boolean
  readonly unlearnPhrases?: readonly string[]
}

export interface Interface {
  readonly status: () => Effect.Effect<Status>
  readonly savePipeline: (model: string, raw: unknown) => Effect.Effect<Parsed>
  readonly removePipeline: (model: string) => Effect.Effect<Removed>
  readonly templates: () => readonly TemplateView[]
  readonly fromTemplate: (input: FromTemplate) => Effect.Effect<Parsed>
  readonly check: (model: string) => Effect.Effect<TrainStore.Health | undefined>
  readonly box: (model: string, step: Exclude<BoxStep, "check" | "adapters" | "forget" | "assign">) => Effect.Effect<TrainBox.Done>
  readonly adapters: (model: string) => Effect.Effect<Adapters>
  readonly forget: (model: string, adapter: string) => Effect.Effect<Forgot>
  readonly pack: (model: string, adapter: string) => Effect.Effect<Packed>
  readonly exportLora: (agent: string, adapter: string) => Effect.Effect<Exported>
  readonly loadLora: (agent: string, from: LoadFrom) => Effect.Effect<Pulled>
  readonly discover: (host: string) => Effect.Effect<TrainBox.Discovered>
  readonly trust: (host: string, password: string) => Effect.Effect<TrainBox.Done>
  readonly agentRuns: (agent: string) => Effect.Effect<readonly TrainStore.Run[]>
  readonly setPlan: (agent: string, input: PlanInput) => Effect.Effect<Planned>
  readonly removePlan: (agent: string) => Effect.Effect<void>
  readonly start: (input: TrainRun.Start) => Effect.Effect<TrainRun.Begun>
  readonly cancel: (runID: string) => Effect.Effect<boolean>
  readonly run: (runID: string) => Effect.Effect<TrainStore.Run | undefined>
  readonly exportPersona: (agent: string) => Effect.Effect<TrainPersona.Persona | undefined>
  readonly importPersona: (agent: string, raw: unknown, file?: string) => Effect.Effect<Imported>
  readonly chooseDataset: (agent: string, file: string) => Effect.Effect<Chosen>
  readonly exampleDataset: (agent: string) => Effect.Effect<ExampleDataset>
  readonly datasetDocument: (agent: string) => Effect.Effect<DatasetDocument>
  readonly saveDatasetDocument: (agent: string, document: unknown) => Effect.Effect<SavedDataset>
  readonly lora: (agent: string) => Effect.Effect<LoraView | undefined>
  readonly runsOn: (agent: string, model: string) => Effect.Effect<RunsOn>
  readonly runOn: (agent: string, model: string, use: RunOn) => Effect.Effect<Forgot>
  readonly lever: (agent: string, lever: Lever) => Effect.Effect<Pulled>
}

export interface BoxAdapter {
  readonly name: string
  readonly served?: string
  readonly trained?: number
  readonly mb?: number
  readonly agent?: string
  readonly agentName?: string
  readonly role: "live" | "candidate" | "earlier" | "unknown"
}

export type Adapters = { readonly ok: true; readonly adapters: readonly BoxAdapter[] } | { readonly ok: false; readonly error: string }

export type Forgot = { readonly ok: true; readonly message: string } | { readonly ok: false; readonly error: string }

export const ADAPTER_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/

export type Exported = { readonly ok: true; readonly file: string; readonly filename: string } | { readonly ok: false; readonly error: string }

export type LoadFrom = { readonly kind: "file"; readonly file: string } | { readonly kind: "adapter"; readonly adapter: string }

const chunksOf = async function* (stream: ReadableStream<Uint8Array>): AsyncIterable<Uint8Array> {
  const reader = stream.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      yield value
    }
  } finally {
    reader.releaseLock()
  }
}

export type Packed = { readonly ok: true; readonly archive: Streamed; readonly filename: string } | { readonly ok: false; readonly error: string }

export const KEEP_ADAPTERS = 3

export const surplusAdapters = (input: {
  readonly newestFirst: readonly string[]
  readonly protectedNames: ReadonlySet<string>
  readonly served: ReadonlySet<string>
  readonly keep?: number
}): string[] =>
  input.newestFirst
    .slice(input.keep ?? KEEP_ADAPTERS)
    .filter((name) => !input.protectedNames.has(name) && !input.served.has(name))

const pruneAdapters = (input: {
  readonly db: Database.Interface["db"]
  readonly agent: string
  readonly root: string
  readonly operatorName: string
  readonly entryOf: (model: string) => Effect.Effect<unknown>
}) =>
  Effect.gen(function* () {
    const plan = yield* TrainStore.plan(input.db, input.agent)
    if (plan === undefined) return
    const pipeline = yield* TrainStore.pipeline(input.db, plan.model)
    if (pipeline === undefined) return
    const own = (yield* TrainStore.adapters(input.db, input.agent)).map((adapter) => adapter.name)
    if (own.length <= KEEP_ADAPTERS) return
    const entry = yield* input.entryOf(pipeline.model)
    const box = (step: "adapters" | "forget", values?: Readonly<Record<string, string>>) =>
      TrainBox.run({ pipeline, step, root: input.root, entry, operatorName: input.operatorName, exec, ...(values === undefined ? {} : { values }) })
    const listed = yield* box("adapters")
    if (!listed.ok) return
    const onBox = boxAdaptersOf(listed.lines)
    const surplus = surplusAdapters({
      newestFirst: own,
      protectedNames: new Set([plan.adapter, plan.candidate].filter((name): name is string => name !== undefined)),
      served: new Set(onBox.filter((item) => item.served !== undefined).map((item) => item.name)),
    })
    for (const adapter of surplus) {
      if (!onBox.some((item) => item.name === adapter)) {
        yield* TrainStore.forgetAdapter(input.db, adapter)
        continue
      }
      const done = yield* box("forget", { ADAPTER: adapter })
      if (done.ok) yield* TrainStore.forgetAdapter(input.db, adapter)
      yield* Log.event("agent.train.adapter.pruned", { "agent.id": input.agent, "train.pruned": done.ok })
    }
  })

const jsonLines = (lines: readonly string[]): Record<string, unknown>[] =>
  lines.flatMap((line) => {
    try {
      const parsed: unknown = JSON.parse(line)
      return typeof parsed === "object" && parsed !== null ? [parsed as Record<string, unknown>] : []
    } catch {
      return []
    }
  })

export const boxAdaptersOf = (lines: readonly string[]): { name: string; served?: string; trained?: number; mb?: number }[] =>
  jsonLines(lines).flatMap((said) => {
    if (said["event"] !== "adapter" || typeof said["name"] !== "string" || !ADAPTER_NAME.test(said["name"])) return []
    const served = said["served"]
    const trained = said["trained"]
    const mb = said["mb"]
    return [
      {
        name: said["name"],
        ...(typeof served === "string" && served !== "" ? { served } : {}),
        ...(typeof trained === "number" ? { trained: trained * 1000 } : {}),
        ...(typeof mb === "number" ? { mb } : {}),
      },
    ]
  })

export const unservedOf = (lines: readonly string[]): string[] =>
  jsonLines(lines).flatMap((said) => {
    const detail = said["detail"]
    return said["event"] === "unserved" && typeof detail === "string" ? detail.split(" ").filter((name) => name !== "") : []
  })

export interface TemplateView {
  readonly id: string
  readonly title: string
  readonly about: string
  readonly setup: string
  readonly values: Readonly<Record<string, string>>
}

export interface FromTemplate {
  readonly template: string
  readonly model: string
  readonly values?: Readonly<Record<string, string>>
}

export type Removed = { readonly ok: true; readonly removed: boolean } | { readonly ok: false; readonly error: string }

export const healthOf = (done: TrainBox.Done, now: number): TrainStore.Health => {
  const said = done.lines.flatMap((line) => {
    try {
      const event = JSON.parse(line) as { readonly event?: unknown; readonly detail?: unknown }
      return typeof event.event === "string" ? [`${event.event}${typeof event.detail === "string" && event.detail !== "" ? `: ${event.detail}` : ""}`] : []
    } catch {
      return []
    }
  })
  const detail = (said.length > 0 ? said : done.lines.filter((line) => line.trim() !== "").slice(-4)).join("\n").slice(0, 2000)
  return { checked: now, alive: done.ok, detail }
}

export const labelServed = (
  detail: string,
  baseModel: string,
  loraOwners: ReadonlyMap<string, string>,
  users: ReadonlyMap<string, readonly string[]> = new Map(),
): string =>
  detail
    .split("\n")
    .map((line) => {
      if (!line.startsWith("serving: ")) return line
      const names = line.slice("serving: ".length).split(" ").filter((name) => name !== "")
      const labelled = names.map((name) => {
        const using = users.get(name) ?? []
        const runBy = using.length === 0 ? "no colleague runs on it" : `${using.join(", ")} ${using.length === 1 ? "runs" : "run"} on it`
        if (name === baseModel) return `${name} (the base model, no LoRA; ${runBy})`
        const owner = loraOwners.get(name)
        return `${name} (${owner === undefined ? "a LoRA trained elsewhere" : `${owner}'s LoRA`}; ${runBy})`
      })
      return `the GPU box serves: ${labelled.join(", ")}`
    })
    .join("\n")

export interface ServedLora {
  readonly model: string
  readonly name: string
  readonly owner?: string
  readonly ownerName?: string
}

export interface KeptAdapter {
  readonly adapter: string
  readonly trained?: number
  readonly owner?: string
  readonly ownerName?: string
}

export type RunsOn =
  | {
      readonly ok: true
      readonly current?: string
      readonly base: string
      readonly own?: string
      readonly served: readonly ServedLora[]
      readonly kept: readonly KeptAdapter[]
      readonly canAssign: boolean
    }
  | { readonly ok: false; readonly error: string }

export type RunOn = { readonly kind: "base" } | { readonly kind: "served"; readonly name: string } | { readonly kind: "adapter"; readonly adapter: string }

export interface LoraView {
  readonly agent: string
  readonly base: string
  readonly onBase: boolean
  readonly servedModel?: string
  readonly onLora: boolean
  readonly live?: string
  readonly candidate?: string
  readonly baked?: string
  readonly fallback?: string
  readonly training: boolean
  readonly forked: boolean
  readonly selfAccess: boolean
  readonly canRestore: boolean
  readonly canBake: boolean
  readonly adapters: readonly TrainStore.Adapter[]
}

export type Lever =
  | { readonly kind: "use"; readonly adapter: string }
  | { readonly kind: "promote" }
  | { readonly kind: "bake"; readonly adapter?: string }
  | { readonly kind: "reset" }
  | { readonly kind: "base" }
  | { readonly kind: "lora" }
  | { readonly kind: "undo" }
  | { readonly kind: "clear" }
  | { readonly kind: "load"; readonly adapter: string }
  | { readonly kind: "fork"; readonly on: boolean }
  | { readonly kind: "training"; readonly on: boolean }
  | { readonly kind: "selfAccess"; readonly on: boolean }

export type Pulled =
  | { readonly ok: true; readonly message: string; readonly run?: TrainStore.Run }
  | { readonly ok: false; readonly error: string }

const modelsOf = (agents: AgentConfigStore.Interface, catalog: CatalogStore.Interface) => {
  const split = (ref: string) => {
    const cut = ref.indexOf("/")
    return { providerID: ref.slice(0, cut), modelID: ref.slice(cut + 1) }
  }
  const entryOf = (ref: string) =>
    Effect.gen(function* () {
      const { providerID, modelID } = split(ref)
      const layers = (yield* catalog.providers())[providerID] ?? []
      return layers.flatMap((layer) => Object.entries(layer.models ?? {})).findLast(([id]) => id === modelID)?.[1]
    })
  const modelOf = (agent: string) => agents.agents().pipe(Effect.map((all) => AgentConfigStore.fold(all[agent] ?? [])?.model))
  const repin = (agent: string, ref: string, words?: Visceral.Words) =>
    Effect.gen(function* () {
      const layers = (yield* agents.agents())[agent] ?? []
      const repinned =
        AgentConfigStore.repinModelWhere(layers, () => true, ref) ??
        (layers.length === 0 ? undefined : [...layers.slice(0, -1), { ...layers.at(-1)!, model: ref }])
      const next = repinned === undefined || words === undefined ? repinned : [...repinned.slice(0, -1), { ...repinned.at(-1)!, outcomeWords: words }]
      if (next === undefined) return
      yield* agents.setLayers(agent, next as never)
      yield* ConfigStoreWrite.refreshDomain("agents").pipe(Effect.ignore)
      yield* Log.event("agent.train.model.switched", { "agent.id": agent })
    })
  const listLora = (agent: string, servedModel: string, baseModel: string) =>
    Effect.gen(function* () {
      const { providerID, modelID } = split(servedModel)
      const layers = (yield* catalog.providers())[providerID]
      if (layers === undefined || layers.length === 0) return
      const listed = layers.flatMap((layer) => Object.entries(layer.models ?? {}))
      const existing = listed.findLast(([id]) => id === modelID)?.[1]
      const current = yield* modelOf(agent)
      const currentEntry = current === undefined || current === servedModel ? undefined : yield* entryOf(current)
      const fallback = existing?.lora?.fallback ?? (current !== undefined && current !== servedModel && currentEntry?.lora === undefined ? current : undefined)
      const lora = { agent, ...(fallback === undefined ? {} : { fallback }) }
      if (existing?.lora?.agent === agent && existing.lora.fallback === lora.fallback && existing.disabled !== true) return
      const baseID = split(baseModel).modelID
      const template = existing ?? listed.findLast(([id]) => id === baseID)?.[1]
      if (template === undefined) return
      const entry = {
        ...template,
        name: template === existing ? (existing.name ?? modelID) : modelID,
        ...(template.api ? { api: { ...template.api, id: modelID } } : {}),
        lora,
        disabled: false,
      }
      yield* catalog.setLayers(ProviderV2.ID.make(providerID), [...layers, { models: { [modelID]: entry } } as ConfigProvider.Info])
      yield* ConfigStoreWrite.refreshDomain("catalog").pipe(Effect.ignore)
    })
  const setWindow = (model: string, context: number) =>
    Effect.gen(function* () {
      const { providerID } = split(model)
      const layers = (yield* catalog.providers())[providerID]
      if (layers === undefined || layers.length === 0) return 0
      const latest = new Map<string, NonNullable<ConfigProvider.Info["models"]>[string]>()
      for (const layer of layers) for (const [id, entry] of Object.entries(layer.models ?? {})) latest.set(id, entry)
      const changed = Object.fromEntries(
        [...latest]
          .filter(([id, entry]) => `${providerID}/${id}` === model || entry.lora?.fallback === model)
          .filter(([, entry]) => entry.limit?.context !== context)
          .map(([id, entry]) => [id, { ...entry, limit: { ...entry.limit, context, output: Math.min(entry.limit?.output ?? 4096, context) } }]),
      )
      if (Object.keys(changed).length === 0) return 0
      yield* catalog.setLayers(ProviderV2.ID.make(providerID), [...layers, { models: changed } as ConfigProvider.Info])
      yield* ConfigStoreWrite.refreshDomain("catalog").pipe(Effect.ignore)
      return Object.keys(changed).length
    })
  return {
    entryOf,
    modelOf,
    repin,
    listLora,
    setWindow,
    enable: (ref: string) =>
      Effect.gen(function* () {
        const { providerID, modelID } = split(ref)
        const layers = (yield* catalog.providers())[providerID]
        const existing = (layers ?? []).flatMap((layer) => Object.entries(layer.models ?? {})).findLast(([id]) => id === modelID)?.[1]
        if (layers === undefined || existing === undefined || existing.disabled !== true) return false
        yield* catalog.setLayers(ProviderV2.ID.make(providerID), [...layers, { models: { [modelID]: { ...existing, disabled: false } } } as ConfigProvider.Info])
        yield* ConfigStoreWrite.refreshDomain("catalog").pipe(Effect.ignore)
        return true
      }),
    toLora: (agent: string, servedModel: string, baseModel: string, words?: Visceral.Words) =>
      listLora(agent, servedModel, baseModel).pipe(Effect.andThen(repin(agent, servedModel, words))),
  }
}

export type Chosen =
  | { readonly ok: true; readonly file: string; readonly examples: number; readonly name: string }
  | { readonly ok: false; readonly error: string }

export type ExampleDataset = { readonly ok: true; readonly file: string } | { readonly ok: false; readonly error: string }

export type DatasetDocument =
  | {
      readonly ok: true
      readonly file?: string
      readonly convertedFrom?: string
      readonly document: Record<string, unknown>
      readonly agentName: string
      readonly userName: string
    }
  | { readonly ok: false; readonly error: string }

export type SavedDataset =
  | { readonly ok: true; readonly file: string; readonly examples?: number; readonly problem?: string }
  | { readonly ok: false; readonly error: string }

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value)

const personaDocumentIn = (file: string): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"))
    return isRecord(parsed) && parsed["format"] === TrainPersona.FORMAT ? parsed : undefined
  } catch {
    return undefined
  }
}

const conversationOf = (example: Dataset.Example): Record<string, unknown> => ({
  ...(example.system === undefined ? {} : { system_prompt: example.system }),
  ...(example.tools === undefined ? {} : { tools: example.tools }),
  messages: example.messages,
})

const freeFile = (folder: string, stem: string): string => {
  for (let index = 1; ; index++) {
    const file = path.join(folder, index === 1 ? `${stem}.persona.json` : `${stem}-${index}.persona.json`)
    if (!existsSync(file)) return file
  }
}

export type Imported =
  | { readonly ok: true; readonly conversations: number; readonly memories: number }
  | { readonly ok: false; readonly error: string }

const examplesAt = (file: string | undefined): Dataset.Example[] => {
  if (file === undefined) return []
  try {
    return DatasetText.examplesIn(readFileSync(file, "utf8"))
  } catch {
    return []
  }
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/Train") {}

export class Runner extends Context.Service<Runner, { readonly running: true }>()("@novaclaw/TrainRunner") {}

const SLEEP_AT = /^([01]?\d|2[0-3]):[0-5]\d$/
export const STYLE_CHARS = 1000
const CHUNK_CHARS = 8_000

const withoutTrainedHash = ({ datasetHash: _trained, ...plan }: TrainStore.Plan): TrainStore.Plan => plan

const checks = new Map<string, { readonly stamp: string; readonly check: PlanDataset }>()

export const datasetCheckOf = (plan: TrainStore.Plan, pipeline: Pipeline | undefined): PlanDataset | undefined => {
  const file = plan.datasetFile
  if (file === undefined) return undefined
  const epochs = TrainRun.epochsOf(pipeline, plan)
  const share = plan.noThinkShare ?? DatasetText.NO_THINK_SHARE
  const budget = pipeline === undefined ? undefined : TrainMemory.budgetOf(valuesOf(pipeline))
  let stamp: string
  try {
    const stat = statSync(file)
    stamp = `${stat.mtimeMs}:${stat.size}:${epochs}:${share}:${JSON.stringify(budget ?? null)}`
  } catch {
    return { error: `${file} cannot be read on this machine` }
  }
  const cached = checks.get(file)
  if (cached?.stamp === stamp) return cached.check
  const read = TrainPersona.readDataset(file)
  const check: PlanDataset = read.ok ? DatasetCheck.checked(DatasetText.mixedWithoutThinking(read.examples, share).examples, epochs, budget) : { error: read.error }
  checks.set(file, { stamp, check })
  return check
}

export const slugOf = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 40) || "agent"

interface StoredPart {
  readonly type?: string
  readonly text?: unknown
  readonly name?: unknown
  readonly state?: {
    readonly status?: unknown
    readonly input?: unknown
    readonly content?: SessionToolContent.Result["content"]
    readonly structured?: unknown
    readonly error?: { readonly message?: unknown }
  }
}

const resultOf = (part: StoredPart): string => {
  const shown = SessionToolContent.serialize({ content: part.state?.content ?? [], structured: part.state?.structured })
  const failure = part.state?.status === "error" && typeof part.state.error?.message === "string" ? part.state.error.message : ""
  return [failure, shown].filter((text) => text.trim() !== "").join(": ")
}

const toolsOf = (type: string, data: unknown): readonly StoredPart[] => {
  const value = data as { content?: readonly StoredPart[] }
  if (type !== "assistant" || !Array.isArray(value.content)) return []
  return value.content
}

export const ACTION_CHARS = 240

const briefly = (text: string, limit: number): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 3)}...`
}

export const actionLinesOf = (type: string, data: unknown): string[] =>
  toolsOf(type, data).flatMap((part) => {
    if (part.type !== "tool" || part.name === "visceral") return []
    const status = part.state?.status
    if (status !== "completed" && status !== "error") return []
    const wrapped = part.name === "tool_call" ? (part.state?.input as { name?: unknown; input?: unknown } | undefined) : undefined
    const name = String(wrapped?.name ?? part.name)
    const input = wrapped === undefined ? part.state?.input : wrapped.input
    return [
      `${name} ${briefly(JSON.stringify(input ?? {}), ACTION_CHARS)} -> ${status === "error" ? "failed: " : ""}${briefly(resultOf(part), ACTION_CHARS) || "(no output)"}`,
    ]
  })

export const TOOL_SEEN_CHARS = 60_000

export const documentsOf = (type: string, data: unknown): Dataset.Document[] =>
  toolsOf(type, data).flatMap((part) => {
    if (part.type !== "tool" || part.state?.status !== "completed") return []
    const wrapped = part.name === "tool_call" ? (part.state?.input as { name?: unknown } | undefined) : undefined
    if (String(wrapped?.name ?? part.name) !== "read") return []
    const file = part.state?.structured as { name?: unknown; uri?: unknown; content?: unknown; encoding?: unknown } | undefined
    if (typeof file?.content !== "string" || file.content.trim() === "" || (file.encoding !== undefined && file.encoding !== "utf8")) return []
    const name = typeof file.name === "string" && file.name !== "" ? file.name : String(file.uri ?? "a file")
    return [{ name, text: file.content, ...(typeof file.uri === "string" ? { uri: file.uri } : {}) }]
  })

export const latestDocuments = (found: readonly (Dataset.Document & { readonly uri?: string })[]): Dataset.Document[] => {
  const byKey = new Map<string, Dataset.Document>()
  for (const document of found) {
    const key = document.uri ?? document.name
    byKey.delete(key)
    byKey.set(key, { name: document.name, text: document.text })
  }
  return [...byKey.values()]
}

export const experienceLinesOf = (type: string, data: unknown): string[] => {
  const text = (data as { text?: unknown }).text
  if (type === "user") return typeof text === "string" && text.trim() !== "" ? [`They said: ${text.trim()}`] : []
  const out: string[] = []
  let said = ""
  for (const part of toolsOf(type, data)) {
    if (part.type === "text" && typeof part.text === "string") said += part.text
    if (part.type !== "tool" || part.state?.status !== "completed" || part.name === "visceral") continue
    const seen = resultOf(part).trim()
    if (seen !== "") out.push(`I used ${String(part.name)} and saw:\n${seen.slice(0, TOOL_SEEN_CHARS)}`)
  }
  return said.trim() === "" ? out : [...out, `I said: ${said.trim()}`]
}

export const runnerLayer = Layer.effect(
  Runner,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const agents = yield* AgentConfigStore.Service
    const catalog = yield* CatalogStore.Service
    const folder = path.join(Global.Path.data, "train")
    const diary = Diary.store(db)

    const configured = (agent: string) => agents.agents().pipe(Effect.map((all) => AgentConfigStore.fold(all[agent] ?? [])))
    const operatorName = AgentConfigStore.resolvedOperatorName(agents)

    const write = (agent: string, prompt: string, extra: string | undefined, temperature: number, model?: string) =>
      Effect.gen(function* () {
        const ref = model ?? (yield* configured(agent))?.model
        if (ref === undefined) return { failed: "the colleague has no model" } satisfies TrainRun.Written
        const cut = ref.indexOf("/")
        const providerID = ref.slice(0, cut)
        const modelID = ref.slice(cut + 1)
        const layers = (yield* catalog.providers())[providerID] ?? []
        const entry = layers
          .map((layer) => (layer as { models?: Record<string, { api?: { id?: string; url?: string } }> }).models?.[modelID])
          .findLast((found) => found !== undefined)
        const url = entry?.api?.url
        if (url === undefined) return { failed: `${ref} is not in the model catalog` } satisfies TrainRun.Written
        const key = (yield* catalog.getCredentials())[url.replace(/\/+$/, "")]
        const body: Record<string, unknown> = {
          model: entry?.api?.id ?? modelID,
          messages: [{ role: "user", content: prompt }],
          max_tokens: 8_000,
          temperature,
        }
        if (extra !== undefined && extra.trim() !== "") Object.assign(body, JSON.parse(extra) as Record<string, unknown>)
        return yield* Effect.promise(async (): Promise<TrainRun.Written> => {
          try {
            const reply = await fetch(`${url.replace(/\/+$/, "")}/chat/completions`, {
              method: "POST",
              headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
              body: JSON.stringify(body),
              signal: AbortSignal.timeout(WRITER_TIMEOUT_MS),
            })
            if (!reply.ok) return { failed: `${reply.status} ${(await reply.text()).slice(0, 300)}` }
            const parsed = (await reply.json()) as { choices?: { message?: { content?: string } }[] }
            return { text: parsed.choices?.[0]?.message?.content ?? "" }
          } catch (error) {
            return { failed: error instanceof Error ? error.message : String(error) }
          }
        })
      })

    const experiences = (agent: string, since: number, until: number) =>
      db
        .select({ type: SessionMessageTable.type, data: SessionMessageTable.data })
        .from(SessionMessageTable)
        .innerJoin(SessionTable, eq(SessionTable.id, SessionMessageTable.session_id))
        .where(
          and(
            eq(SessionTable.agent, AgentV2.ID.make(agent)),
            gte(SessionMessageTable.time_created, since),
            lte(SessionMessageTable.time_created, until),
          ),
        )
        .orderBy(asc(SessionMessageTable.time_created), asc(SessionMessageTable.seq))
        .all()
        .pipe(
          Effect.map((rows): TrainRun.Experience => {
            const lines = rows
              .flatMap((row) => experienceLinesOf(row.type, row.data))
              .filter((line) => !/^They said: \[(Automated NovaClaw|NovaClaw harness)/.test(line))
            return {
              chunks: DatasetText.chunksOf(lines.join("\n\n"), CHUNK_CHARS),
              ...(rows.length === 0 ? {} : { actions: rows.flatMap((row) => actionLinesOf(row.type, row.data)) }),
              documents: latestDocuments(rows.flatMap((row) => documentsOf(row.type, row.data))),
            }
          }),
          Effect.orElseSucceed((): TrainRun.Experience => ({ chunks: [] })),
        )

    const switchModel = modelsOf(agents, catalog).toLora

    const hostFor = (writerBody: string | undefined): TrainRun.Host => ({
      db,
      folder,
      now: () => Date.now(),
      realNow: () => Date.now(),
      who: (agent) =>
        Effect.gen(function* () {
          const config = yield* configured(agent)
          if (config === undefined) return undefined
          const plan = yield* TrainStore.plan(db, agent)
          const name = config.name?.trim() || agent
          const identity: TrainRun.Who = {
            name,
            slug: slugOf(name),
            operatorName: yield* operatorName,
            ...(config.personality === undefined ? {} : { personality: config.personality }),
            ...(config.model === undefined ? {} : { model: config.model }),
            ...(config.visceralMode === true && config.visceralDiary !== false
              ? { diary: true }
              : {}),
            ...(plan?.identity ?? {}),
          }
          return identity
        }),
      pages: (agent, from, to) =>
        diary.list(agent, { ...(from === undefined ? {} : { from }), to }).pipe(
          Effect.map((pages) => pages.map((page): Dataset.Page => ({ day: page.day, text: page.text }))),
        ),
      experiences,
      write: (agent, prompt, options) => write(agent, prompt, writerBody, options?.temperature ?? TrainRun.WRITING_TEMPERATURE, options?.model),
      switchModel,
      install: (pipeline) =>
        Effect.gen(function* () {
          if (pipeline.steps.install === undefined) return { ok: true, lines: [] }
          return yield* TrainBox.run({
            pipeline,
            step: "install",
            root: folder,
            entry: yield* modelsOf(agents, catalog).entryOf(pipeline.model),
            operatorName: yield* operatorName,
            exec,
          })
        }),
      exec,
    })

    const clockedHost = (writerBody: string | undefined) =>
      InstanceClock.offset(db).pipe(
        Effect.map((offset): TrainRun.Host => ({ ...hostFor(writerBody), now: InstanceClock.clockOf(offset) })),
      )

    const performNext = Effect.gen(function* () {
        if ((yield* TrainStore.active(db)) !== undefined) return
      const now = InstanceClock.clockOf(yield* InstanceClock.offset(db))()
      for (const plan of yield* TrainStore.plans(db)) {
        if ((yield* TrainStore.open(db, plan.agent)) !== undefined) continue
        const night = TrainRun.due(plan, now)
        if (night === undefined) continue
        const scheduled = yield* TrainRun.scheduleNight({ db, now: () => now }, plan, night)
        if (scheduled.kind === "refused")
          yield* Log.event("agent.train.refused", { "agent.id": plan.agent })
      }
      const next = (yield* TrainStore.queued(db))[0]
      if (next === undefined) return
      const plan = yield* TrainStore.plan(db, next.agent)
      const pipeline = plan === undefined ? undefined : yield* TrainStore.pipeline(db, plan.model)
      const host = yield* clockedHost(pipeline?.values["WRITER_BODY"])
      yield* Log.event("agent.train.started", { "agent.id": next.agent, "agent.train.priming": next.kind === "priming" })
      const done = yield* TrainRun.perform(host, next.id)
      yield* Log.event("agent.train.finished", { "agent.id": next.agent, "agent.train.succeeded": done?.state === "succeeded" })
      if (done?.state === "succeeded" && TrainRun.testsAfter(done.kind) && plan?.testAfter === true && pipeline?.steps.test !== undefined)
        yield* TrainRun.begin(host, { agent: next.agent, kind: "test" })
      if (done?.state === "succeeded" && (done.kind === "priming" || done.kind === "nightly"))
        yield* pruneAdapters({
          db,
          agent: next.agent,
          root: folder,
          operatorName: yield* operatorName,
          entryOf: (model) => modelsOf(agents, catalog).entryOf(model),
        }).pipe(Effect.catchCause((cause) => Log.event("agent.train.prune.failed", { "instance.cause": Log.fault(cause) })))
    })

    const interrupted = yield* TrainStore.abandon(db, Date.now())
    const restartHost = yield* clockedHost(undefined)
    for (const run of interrupted) yield* TrainRun.requeue(restartHost, run)
    yield* performNext.pipe(
      Effect.catchCause((cause) => Log.event("agent.train.sweep.failed", { "instance.cause": Log.fault(cause) })),
      Effect.repeat(Schedule.spaced(Duration.seconds(RUNNER_TICK_SECONDS))),
      Effect.delay(Duration.seconds(10)),
      Effect.forkScoped,
    )

    return Runner.of({ running: true })
  }),
)

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const agents = yield* AgentConfigStore.Service
    const catalog = yield* CatalogStore.Service
    const models = modelsOf(agents, catalog)
    const configured = (agent: string) => agents.agents().pipe(Effect.map((all) => AgentConfigStore.fold(all[agent] ?? [])))
    const operatorName = AgentConfigStore.resolvedOperatorName(agents)
    const boxStep = (pipeline: Pipeline, step: BoxStep, values?: Readonly<Record<string, string>>) =>
      Effect.gen(function* () {
        return yield* TrainBox.run({
          pipeline,
          step,
          root: path.join(Global.Path.data, "train"),
          entry: yield* models.entryOf(pipeline.model),
          operatorName: yield* AgentConfigStore.resolvedOperatorName(agents),
          exec,
          ...(values === undefined ? {} : { values }),
        })
      })
    const begin = (input: TrainRun.Start) =>
      Effect.gen(function* () {
        const now = InstanceClock.clockOf(yield* InstanceClock.offset(db))
        return yield* TrainRun.begin({ db, now }, input)
      })
    const loraView = (agent: string) =>
      Effect.gen(function* () {
        const plan = yield* TrainStore.plan(db, agent)
        if (plan === undefined) return undefined
        const pipeline = yield* TrainStore.pipeline(db, plan.model)
        const entry = plan.servedModel === undefined ? undefined : yield* models.entryOf(plan.servedModel)
        const current = yield* models.modelOf(agent)
        const view: LoraView = {
          agent,
          base: plan.model,
          onBase: current === plan.model,
          ...(plan.servedModel === undefined ? {} : { servedModel: plan.servedModel }),
          onLora: plan.servedModel !== undefined && current === plan.servedModel,
          ...(plan.adapter === undefined ? {} : { live: plan.adapter }),
          ...(plan.candidate === undefined ? {} : { candidate: plan.candidate }),
          ...(plan.baked === undefined ? {} : { baked: plan.baked }),
          ...(entry?.lora?.fallback === undefined ? {} : { fallback: entry.lora.fallback }),
          training: plan.enabled,
          forked: plan.hold === true,
          selfAccess: plan.selfAccess !== false,
          canRestore: pipeline?.steps.rollback !== undefined,
          canBake: pipeline?.steps.bake !== undefined,
          adapters: yield* TrainStore.adapters(db, agent),
        }
        return view
      })
    const labelHealth = (model: string, health: TrainStore.Health) =>
      Effect.gen(function* () {
        const providerID = providerOf(model)
        const all = yield* agents.agents()
        const named = (agent: string) => AgentConfigStore.fold(all[agent] ?? [])?.name?.trim() || agent
        const loraOwners = new Map<string, string>()
        for (const plan of yield* TrainStore.plans(db))
          if (plan.servedModel?.startsWith(`${providerID}/`)) loraOwners.set(plan.servedModel.slice(providerID.length + 1), named(plan.agent))
        const users = new Map<string, string[]>()
        for (const [agent, layers] of Object.entries(all)) {
          const current = AgentConfigStore.fold(layers)?.model
          if (current === undefined || !current.startsWith(`${providerID}/`)) continue
          const name = current.slice(providerID.length + 1)
          users.set(name, [...(users.get(name) ?? []), named(agent)])
        }
        return { ...health, detail: labelServed(health.detail, model.slice(providerID.length + 1), loraOwners, users) }
      })
    const agentNames = Effect.map(agents.agents(), (all) => (agent: string) => AgentConfigStore.fold(all[agent] ?? [])?.name?.trim() || agent)
    const ownSlotOf = (pipeline: Pipeline, agentName: string) => servedModelOf(pipeline).replaceAll(mark("AGENT_SLUG"), slugOf(agentName))
    const runsOnView = (agent: string, model: string) =>
      Effect.gen(function* () {
        const pipeline = yield* TrainStore.pipeline(db, model)
        if (pipeline === undefined) return { ok: false as const, error: `${model} has no training pipeline` }
        const done = yield* boxStep(pipeline, "adapters")
        if (!done.ok) return { ok: false as const, error: done.lines.slice(-3).join("\n") || "the GPU box did not list its adapters" }
        const listed = boxAdaptersOf(done.lines)
        const providerID = providerOf(model)
        const named = yield* agentNames
        const owners = yield* TrainStore.owners(db, listed.map((item) => item.name))
        const plans = yield* TrainStore.plans(db)
        const ownerOf = (owner: string | undefined) => (owner === undefined ? {} : { owner, ownerName: named(owner) })
        const served = [...new Set(listed.flatMap((item) => (item.served === undefined ? [] : [item.served])))].map((name): ServedLora => {
          const adapter = listed.find((item) => item.served === name)?.name
          const trainer = plans.find((each) => each.servedModel === `${providerID}/${name}`)?.agent ?? (adapter === undefined ? undefined : owners.get(adapter))
          return { model: `${providerID}/${name}`, name, ...ownerOf(trainer) }
        })
        const kept = listed
          .filter((item) => item.served === undefined)
          .map((item): KeptAdapter => ({ adapter: item.name, ...(item.trained === undefined ? {} : { trained: item.trained }), ...ownerOf(owners.get(item.name)) }))
          .toSorted((a, b) => (b.trained ?? 0) - (a.trained ?? 0))
        const plan = yield* TrainStore.plan(db, agent)
        const ownSlot = ownSlotOf(pipeline, named(agent))
        const current = yield* models.modelOf(agent)
        const view: RunsOn = {
          ok: true,
          base: model,
          served: served.toSorted((a, b) => Number(b.model === ownSlot) - Number(a.model === ownSlot) || a.name.localeCompare(b.name)),
          kept,
          canAssign: pipeline.steps["assign"] !== undefined && plan?.adapter === undefined,
          ...(served.some((item) => item.model === ownSlot) ? { own: ownSlot } : {}),
          ...(current === undefined ? {} : { current }),
        }
        return view
      })
    const runOn = (agent: string, model: string, use: RunOn) =>
      Effect.gen(function* () {
        const pipeline = yield* TrainStore.pipeline(db, model)
        if (pipeline === undefined) return { ok: false as const, error: `${model} has no training pipeline` }
        if (((yield* agents.agents())[agent] ?? []).length === 0) return { ok: false as const, error: `there is no colleague ${agent}` }
        const name = (yield* agentNames)(agent)
        if (use.kind === "base") {
          yield* models.repin(agent, model)
          return { ok: true as const, message: `${name} runs on the base model ${model}, with no LoRA` }
        }
        const ref = use.kind === "served" ? `${providerOf(model)}/${use.name}` : ownSlotOf(pipeline, name)
        if (use.kind === "served") {
          if (!ADAPTER_NAME.test(use.name)) return { ok: false as const, error: `${use.name} is not a served model name` }
          const listed = yield* boxStep(pipeline, "adapters")
          if (!boxAdaptersOf(listed.lines).some((item) => item.served === use.name)) return { ok: false as const, error: `the GPU box does not serve ${use.name}` }
        } else {
          if (!ADAPTER_NAME.test(use.adapter)) return { ok: false as const, error: `${use.adapter} is not an adapter name` }
          const plan = yield* TrainStore.plan(db, agent)
          if (plan?.adapter !== undefined)
            return { ok: false as const, error: `${name} trains its own LoRA; serve one of its earlier adapters from the LoRA section, or pick a served name` }
          const active = yield* TrainStore.active(db)
          if (active !== undefined && active.model === model) return { ok: false as const, error: `run ${active.id} is using this pipeline now; wait for it or cancel it first` }
          const slug = ref.slice(ref.indexOf("/") + 1)
          const assigned = yield* boxStep(pipeline, "assign", { AGENT_SLUG: slug, ADAPTER: use.adapter })
          if (!assigned.ok) return { ok: false as const, error: assigned.lines.slice(-3).join("\n") || `${use.adapter} could not be served` }
        }
        const trainer = (yield* TrainStore.plans(db)).find((each) => each.servedModel === ref)?.agent
        if ((yield* models.entryOf(ref)) === undefined) yield* models.listLora(trainer ?? agent, ref, model)
        const enabled = yield* models.enable(ref)
        yield* models.repin(agent, ref)
        const owner = (yield* TrainStore.plans(db)).find((each) => each.servedModel === ref)?.agent
        return {
          ok: true as const,
          message:
            (enabled ? `${ref} was switched off in Models and is on again; ` : "") +
            (use.kind === "adapter"
              ? `${use.adapter} is served as ${ref}, and ${name} runs on it`
              : owner === undefined || owner === agent
                ? `${name} runs on ${ref}`
                : `${name} runs on ${(yield* agentNames)(owner)}'s LoRA ${ref}, as you assigned`),
        }
      })
    const started = (begun: TrainRun.Begun, message: string): Pulled =>
      "run" in begun ? { ok: true, message, run: begun.run } : { ok: false, error: begun.refused }

    const renderStep = (pipeline: Pipeline, step: BoxStep, values: Readonly<Record<string, string>>) =>
      Effect.gen(function* () {
        const all = yield* agents.agents()
        return yield* TrainBox.render({
          pipeline,
          step,
          root: path.join(Global.Path.data, "train"),
          entry: yield* models.entryOf(pipeline.model),
          operatorName: yield* AgentConfigStore.resolvedOperatorName(agents),
          values,
        })
      })

    const loadLora = (agent: string, from: LoadFrom) =>
      Effect.gen(function* () {
        const name = (yield* agentNames)(agent)
        const plan = yield* TrainStore.plan(db, agent)
        if (plan === undefined) return { ok: false as const, error: `${name} has no training plan, so no model to run a LoRA on; give ${name} a plan first` }
        const open = yield* TrainStore.open(db, agent)
        if (open !== undefined) return { ok: false as const, error: `run ${open.id} is ${open.state}; wait for it or stop it first` }
        const pipeline = yield* TrainStore.pipeline(db, plan.model)
        if (pipeline === undefined) return { ok: false as const, error: `${plan.model} has no training pipeline` }
        if (pipeline.steps["unpack"] === undefined)
          return { ok: false as const, error: `the pipeline of ${plan.model} has no unpack step; install the pipeline again from its template to add it` }
        if (pipeline.steps["rollback"] === undefined) return { ok: false as const, error: `the pipeline of ${plan.model} has no rollback step to serve a loaded LoRA with` }

        type Source = {
          readonly label: string
          readonly model: string
          readonly archive: () => { readonly chunks: AsyncIterable<Uint8Array>; readonly done: Promise<string | undefined>; readonly stop: () => void }
          readonly dataset?: () => AsyncIterable<Uint8Array>
          readonly facts: Pick<TrainStore.Run, "loss" | "validationLoss" | "epochs" | "examples">
        }
        let source: Source
        if (from.kind === "file") {
          const opened = yield* Effect.promise(() => LoraPackage.open(from.file))
          if (!opened.ok) return { ok: false as const, error: opened.error }
          const manifest = opened.manifest
          source = {
            label: `${manifest.adapter}${manifest.trainedBy === undefined ? "" : ` (trained by ${manifest.trainedBy})`} from a saved file`,
            model: manifest.model,
            archive: () => ({ chunks: opened.archive(), done: Promise.resolve(undefined), stop: () => undefined }),
            ...(opened.dataset === undefined ? {} : { dataset: opened.dataset }),
            facts: {
              ...(manifest.loss === undefined ? {} : { loss: manifest.loss }),
              ...(manifest.validationLoss === undefined ? {} : { validationLoss: manifest.validationLoss }),
              ...(manifest.epochs === undefined ? {} : { epochs: manifest.epochs }),
              ...(manifest.examples === undefined ? {} : { examples: manifest.examples }),
            },
          }
        } else {
          if (!ADAPTER_NAME.test(from.adapter)) return { ok: false as const, error: `${from.adapter} is not an adapter name` }
          const owner = (yield* TrainStore.owners(db, [from.adapter])).get(from.adapter)
          if (owner === undefined) return { ok: false as const, error: `no colleague here trained ${from.adapter}` }
          if (owner === agent) return { ok: false as const, error: `${from.adapter} is already one of ${name}'s adapters; use it from the list instead` }
          const produced = (yield* TrainStore.runs(db, owner, 500)).find((each) => each.adapter === from.adapter && TrainStore.carriesAdapter(each.kind))
          if (produced === undefined || produced.adapterRemoved === true) return { ok: false as const, error: `${from.adapter} is no longer on the GPU box` }
          const pack = yield* renderStep(pipeline, "pack", { ADAPTER: from.adapter })
          if ("failure" in pack) return { ok: false as const, error: pack.failure }
          const ownerName = (yield* agentNames)(owner)
          const datasetFile = produced.dataset
          source = {
            label: `${ownerName}'s ${from.adapter}`,
            model: produced.model,
            archive: () => {
              const streamed = streamExec({ command: pack.command, cwd: pack.folder })
              return { chunks: chunksOf(streamed.stdout), done: streamed.failure, stop: streamed.stop }
            },
            ...(datasetFile !== undefined && existsSync(datasetFile) ? { dataset: () => createReadStream(datasetFile) } : {}),
            facts: {
              ...(produced.loss === undefined ? {} : { loss: produced.loss }),
              ...(produced.validationLoss === undefined ? {} : { validationLoss: produced.validationLoss }),
              ...(produced.epochs === undefined ? {} : { epochs: produced.epochs }),
              ...(produced.examples === undefined ? {} : { examples: produced.examples }),
            },
          }
        }
        if (source.model !== plan.model)
          return { ok: false as const, error: `${source.label} was trained on ${source.model}, and ${name} trains on ${plan.model}; a LoRA only fits the base model it was trained on` }

        const now = InstanceClock.clockOf(yield* InstanceClock.offset(db))()
        const slug = slugOf(name)
        const adapter = LoraPackage.loadedName(slug, now)
        const unpack = yield* renderStep(pipeline, "unpack", { ADAPTER: adapter })
        if ("failure" in unpack) return { ok: false as const, error: unpack.failure }
        const lines: string[] = []
        const archive = source.archive()
        const fed = yield* Effect.promise(() =>
          feed({ command: unpack.command, cwd: unpack.folder, source: archive.chunks, timeoutMs: minutesFor(pipeline, "unpack") * 60_000, onLine: (line) => lines.push(line) }),
        )
        archive.stop()
        const packFailure = yield* Effect.promise(() => archive.done)
        if (fed.exitCode !== 0 || packFailure !== undefined) {
          const said = lines.flatMap((line) => {
            try {
              const event = JSON.parse(line) as { event?: string; detail?: string }
              return event.event === "failed" && typeof event.detail === "string" ? [event.detail] : []
            } catch {
              return []
            }
          })
          const reason = fed.timedOut ? `it took longer than ${minutesFor(pipeline, "unpack")} minutes` : said.at(-1) ?? packFailure ?? lines.slice(-3).join("\n")
          return { ok: false as const, error: `${source.label} could not be stored on the GPU box: ${reason || "the unpack step failed"}` }
        }

        const id = `tr_${TrainRun.stampOf(now)}_${Math.random().toString(36).slice(2, 7)}`
        let dataset: string | undefined
        if (source.dataset !== undefined) {
          const target = path.join(Global.Path.data, "train", slug, `${id}.jsonl`)
          const copied = yield* Effect.promise(() =>
            Directory.ensure(path.dirname(target))
              .then(() => pipeStreams(Readable.from(source.dataset!()), createWriteStream(target)))
              .then(
                () => true,
                () => false,
              ),
          )
          if (copied) dataset = target
        }
        const message = `${adapter} is ${source.label}, loaded for ${name}`
        yield* TrainStore.recordLoaded(db, {
          id,
          agent,
          model: plan.model,
          adapter,
          started: now,
          message,
          log: [...lines, `loaded ${source.label} as ${adapter}`].join("\n"),
          ...(plan.adapter === undefined ? {} : { previousAdapter: plan.adapter }),
          ...(dataset === undefined ? {} : { dataset }),
          ...source.facts,
        })
        return started(yield* begin({ agent, kind: "restore", adapter }), `${message}; it is being served`)
      })

    const forgetAdapter = (model: string, adapter: string, options: { readonly evenIfServed?: boolean } = {}) =>
      Effect.gen(function* () {
        if (!ADAPTER_NAME.test(adapter)) return { ok: false as const, error: `${adapter} is not an adapter name` }
        const pipeline = yield* TrainStore.pipeline(db, model)
        if (pipeline === undefined) return { ok: false as const, error: `${model} has no training pipeline` }
        const active = yield* TrainStore.active(db)
        if (active !== undefined && active.model === model)
          return { ok: false as const, error: `run ${active.id} is using this pipeline now; wait for it or cancel it first` }
        const all = yield* agents.agents()
        const nameOf = (agent: string) => AgentConfigStore.fold(all[agent] ?? [])?.name?.trim() || agent
        const holder = (yield* TrainStore.plans(db)).find((plan) => plan.adapter === adapter || plan.candidate === adapter)
        if (holder !== undefined)
          return {
            ok: false as const,
            error:
              holder.adapter === adapter
                ? `${adapter} is ${nameOf(holder.agent)}'s live adapter, and the next night trains on from it; serve an earlier one for ${nameOf(holder.agent)} first, or remove their training plan`
                : `${adapter} is ${nameOf(holder.agent)}'s candidate; promote it or let a later night replace it first`,
          }
        const listed = yield* boxStep(pipeline, "adapters")
        const served = boxAdaptersOf(listed.lines).find((item) => item.name === adapter)?.served
        if (served !== undefined && options.evenIfServed !== true)
          return {
            ok: false as const,
            error: `${adapter} is being served as ${served}, so someone may be running on it, perhaps on another NovaClaw instance; move them to another model first (Runs on), then delete it`,
          }
        const done = yield* boxStep(pipeline, "forget", { ADAPTER: adapter })
        if (!done.ok) return { ok: false as const, error: done.lines.slice(-3).join("\n") || `${adapter} could not be deleted` }
        yield* TrainStore.forgetAdapter(db, adapter)
        const unserved = unservedOf(done.lines).map((name) => `${providerOf(model)}/${name}`)
        const moved: string[] = []
        for (const [agent, layers] of Object.entries(all)) {
          const current = AgentConfigStore.fold(layers)?.model
          if (current === undefined || !unserved.includes(current)) continue
          const entry = yield* models.entryOf(current)
          yield* models.repin(agent, entry?.lora?.fallback ?? model)
          moved.push(nameOf(agent))
        }
        return {
          ok: true as const,
          message: [
            `${adapter} is deleted from the GPU box`,
            ...(moved.length === 0 ? [] : [`${moved.join(", ")} ${moved.length === 1 ? "is" : "are"} back on the model from before the LoRA`]),
          ].join("; "),
        }
      })

    return Service.of({
      lora: loraView,
      runsOn: runsOnView,
      runOn,
      lever: (agent, lever) =>
        Effect.gen(function* () {
          const plan = yield* TrainStore.plan(db, agent)
          if (plan === undefined) return { ok: false as const, error: `${agent} has no training plan, so it has no LoRA to manage` }
          const now = Date.now()
          if (lever.kind === "load") return yield* loadLora(agent, { kind: "adapter", adapter: lever.adapter })
          if (lever.kind === "use") return started(yield* begin({ agent, kind: "restore", adapter: lever.adapter }), `${lever.adapter} is being served again`)
          if (lever.kind === "promote") {
            if (plan.candidate === undefined) return { ok: false as const, error: "there is no candidate to promote: no forked night has passed yet" }
            return started(yield* begin({ agent, kind: "restore", adapter: plan.candidate }), `${plan.candidate} is being promoted to live`)
          }
          if (lever.kind === "bake") {
            const adapter = lever.adapter ?? plan.adapter
            if (adapter === undefined) return { ok: false as const, error: "there is no adapter to make permanent yet" }
            return started(yield* begin({ agent, kind: "bake", adapter }), `${adapter} is being made permanent`)
          }
          if (lever.kind === "reset") {
            const entry = plan.servedModel === undefined ? undefined : yield* models.entryOf(plan.servedModel)
            const fallback = entry?.lora?.fallback
            if (fallback === undefined) return { ok: false as const, error: "no model from before the LoRA is recorded for this colleague" }
            yield* models.repin(agent, fallback)
            yield* TrainStore.savePlan(db, { ...plan, enabled: false }, now)
            return { ok: true as const, message: `back on ${fallback}, the model from before the LoRA; sleep training is paused` }
          }
          if (lever.kind === "undo") {
            if (plan.adapter === undefined) return { ok: false as const, error: "no trained adapter is live for this colleague, so there is nothing to undo" }
            const open = yield* TrainStore.open(db, agent)
            if (open !== undefined) return { ok: false as const, error: `run ${open.id} is ${open.state}; stop it first` }
            const undone = plan.adapter
            const previous = (yield* TrainStore.runs(db, agent, 200)).find((each) => each.adapter === undone && each.kind !== "restore")?.previousAdapter
            if (previous !== undefined) {
              yield* TrainStore.savePlan(db, { ...plan, enabled: false }, now)
              return started(
                yield* begin({ agent, kind: "restore", adapter: previous }),
                `${undone} is undone: ${previous} is being served again, and sleep training is paused so the next night does not repeat it`,
              )
            }
            const { adapter: _undone, servedModel: _served, candidate: _candidate, ...rest } = plan
            yield* runOn(agent, plan.model, { kind: "base" })
            yield* TrainStore.savePlan(db, { ...rest, enabled: false }, now)
            return {
              ok: true as const,
              message: `${undone} is undone: back on the base model with no LoRA, and sleep training is paused. Fix the training set (Write set, or Export, edit and Import), then press Train`,
            }
          }
          if (lever.kind === "clear") {
            const open = yield* TrainStore.open(db, agent)
            if (open !== undefined) return { ok: false as const, error: `run ${open.id} is ${open.state}; stop it first` }
            yield* runOn(agent, plan.model, { kind: "base" })
            const { adapter: _live, servedModel: _served, candidate: _candidate, ...rest } = plan
            yield* TrainStore.savePlan(db, { ...rest, enabled: false, hold: false }, now)
            const own = (yield* TrainStore.adapters(db, agent)).map((each) => each.name)
            const kept: string[] = []
            for (const adapter of own) {
              const done = yield* forgetAdapter(plan.model, adapter, { evenIfServed: true })
              if (!done.ok) kept.push(adapter)
            }
            const cleared = own.length - kept.length
            return {
              ok: true as const,
              message: [
                `back on the base model ${plan.model} with no LoRA; ${cleared} personal ${cleared === 1 ? "LoRA is" : "LoRAs are"} deleted and sleep training is paused. Press Train to start fresh`,
                ...(kept.length === 0 ? [] : [`${kept.join(", ")} could not be deleted from the GPU box`]),
                ...(plan.baked === undefined ? [] : [`${plan.baked} was baked into the base weights earlier and stays`]),
              ].join("; "),
            }
          }
          if (lever.kind === "base") return yield* runOn(agent, plan.model, { kind: "base" })
          if (lever.kind === "lora") {
            if (plan.servedModel === undefined || plan.adapter === undefined)
              return { ok: false as const, error: "this colleague has no trained adapter yet; it stays on the base model" }
            yield* models.toLora(agent, plan.servedModel, plan.model)
            return { ok: true as const, message: `on its own LoRA ${plan.servedModel} (${plan.adapter})` }
          }
          if (lever.kind === "fork") {
            yield* TrainStore.savePlan(db, { ...plan, hold: lever.on }, now)
            return {
              ok: true as const,
              message: lever.on
                ? `forked: ${plan.adapter ?? "the stable adapter"} stays live; nights that pass are kept as candidates until one is promoted`
                : "not forked: the next night that passes goes live",
            }
          }
          if (lever.kind === "training") {
            yield* TrainStore.savePlan(db, { ...plan, enabled: lever.on }, now)
            return { ok: true as const, message: lever.on ? "sleep training is on" : "sleep training is paused; the live adapter stays" }
          }
          yield* TrainStore.savePlan(db, { ...plan, selfAccess: lever.on }, now)
          return { ok: true as const, message: lever.on ? "the colleague may manage its own training" : "the colleague may no longer manage its own training" }
        }),
      status: () =>
        Effect.gen(function* () {
          const all = yield* agents.agents()
          const stored = yield* TrainStore.stored(db)
          const plans = (yield* TrainStore.plans(db)).map((plan) => {
            const check = datasetCheckOf(plan, stored.find((item) => item.pipeline.model === plan.model)?.pipeline)
            return {
              ...plan,
              agentName: AgentConfigStore.fold(all[plan.agent] ?? [])?.name?.trim() || plan.agent,
              ...(check === undefined ? {} : { datasetCheck: check }),
            }
          })
          const active = yield* TrainStore.active(db)
          return {
            pipelines: yield* Effect.forEach(stored, (item) =>
              item.health === undefined ? Effect.succeed(item) : labelHealth(item.pipeline.model, item.health).pipe(Effect.map((health) => ({ ...item, health }))),
            ),
            plans,
            ...(active === undefined ? {} : { active }),
            queued: yield* TrainStore.queued(db),
            recent: yield* TrainStore.runs(db, undefined, 12),
          }
        }),
      savePipeline: (model, raw) =>
        Effect.gen(function* () {
          const parsed = parse(model, raw)
          if (parsed.ok) yield* TrainStore.savePipeline(db, parsed.pipeline, Date.now())
          return parsed
        }),
      removePipeline: (model) =>
        Effect.gen(function* () {
          const using = (yield* TrainStore.plans(db)).filter((plan) => plan.model === model)
          if (using.length > 0) {
            const all = yield* agents.agents()
            const names = using.map((plan) => AgentConfigStore.fold(all[plan.agent] ?? [])?.name?.trim() || plan.agent)
            return {
              ok: false as const,
              error: `${names.join(", ")} ${names.length === 1 ? "trains" : "train"} with it; move ${names.length === 1 ? "that colleague" : "them"} to another trainable model first`,
            }
          }
          return { ok: true as const, removed: yield* TrainStore.removePipeline(db, model) }
        }),
      templates: () =>
        TEMPLATES.map((item) => ({
          id: item.id,
          title: item.title,
          about: String(item.definition["about"] ?? ""),
          setup: String(item.definition["setup"] ?? ""),
          values: { ...(item.definition["values"] as Record<string, string>) },
        })),
      fromTemplate: (input) =>
        Effect.gen(function* () {
          const chosen = template(input.template)
          if (chosen === undefined) return { ok: false as const, error: `no pipeline template ${input.template}` }
          const values = { ...(chosen.definition["values"] as Record<string, string>), ...input.values }
          const parsed = parse(input.model, { ...chosen.definition, template: chosen.id, values })
          if (parsed.ok) yield* TrainStore.savePipeline(db, parsed.pipeline, Date.now())
          return parsed
        }),
      check: (model) =>
        Effect.gen(function* () {
          const pipeline = yield* TrainStore.pipeline(db, model)
          if (pipeline === undefined) return undefined
          const health =
            pipeline.steps.check === undefined
              ? { checked: Date.now(), alive: true, detail: "this pipeline has no check step, so it is taken as ready" }
              : healthOf(yield* boxStep(pipeline, "check"), Date.now())
          yield* TrainStore.saveHealth(db, model, health)
          return yield* labelHealth(model, health)
        }),
      box: (model, step) =>
        Effect.gen(function* () {
          const pipeline = yield* TrainStore.pipeline(db, model)
          if (pipeline === undefined) return { ok: false, lines: [`${model} has no training pipeline`] }
          const active = yield* TrainStore.active(db)
          if (active !== undefined && active.model === model) return { ok: false, lines: [`run ${active.id} is using this pipeline now; wait for it or cancel it first`] }
          const done = yield* boxStep(pipeline, step)
          if (!done.ok || step !== "serve") return done
          const context = Number(valuesOf(pipeline)["CONTEXT"])
          if (!Number.isSafeInteger(context) || context <= 0) return done
          const updated = yield* models.setWindow(pipeline.model, context)
          return updated === 0 ? done : { ...done, lines: [...done.lines, `${updated} model${updated === 1 ? "" : "s"} now ${updated === 1 ? "has" : "have"} a ${context}-token window`] }
        }),
      adapters: (model) =>
        Effect.gen(function* () {
          const pipeline = yield* TrainStore.pipeline(db, model)
          if (pipeline === undefined) return { ok: false as const, error: `${model} has no training pipeline` }
          const done = yield* boxStep(pipeline, "adapters")
          if (!done.ok) return { ok: false as const, error: done.lines.slice(-3).join("\n") || "the GPU box did not list its adapters" }
          const listed = boxAdaptersOf(done.lines)
          const owners = yield* TrainStore.owners(db, listed.map((item) => item.name))
          const plans = (yield* TrainStore.plans(db)).filter((plan) => plan.model === model)
          const all = yield* agents.agents()
          const adapters = listed.map((item): BoxAdapter => {
            const owner = owners.get(item.name) ?? plans.find((plan) => plan.adapter === item.name || plan.candidate === item.name)?.agent
            const plan = plans.find((each) => each.agent === owner)
            const role = plan?.adapter === item.name ? "live" : plan?.candidate === item.name ? "candidate" : owner === undefined ? "unknown" : "earlier"
            return {
              ...item,
              role,
              ...(owner === undefined ? {} : { agent: owner, agentName: AgentConfigStore.fold(all[owner] ?? [])?.name?.trim() || owner }),
            }
          })
          return { ok: true as const, adapters: adapters.toSorted((a, b) => (b.trained ?? 0) - (a.trained ?? 0)) }
        }),
      forget: (model, adapter) => forgetAdapter(model, adapter),
      pack: (model, adapter) =>
        Effect.gen(function* () {
          if (!ADAPTER_NAME.test(adapter)) return { ok: false as const, error: `${adapter} is not an adapter name` }
          const pipeline = yield* TrainStore.pipeline(db, model)
          if (pipeline === undefined) return { ok: false as const, error: `${model} has no training pipeline` }
          const rendered = yield* TrainBox.render({
            pipeline,
            step: "pack",
            root: path.join(Global.Path.data, "train"),
            entry: yield* models.entryOf(pipeline.model),
            operatorName: yield* AgentConfigStore.resolvedOperatorName(agents),
            values: { ADAPTER: adapter },
          })
          if ("failure" in rendered) return { ok: false as const, error: rendered.failure }
          return { ok: true as const, archive: streamExec({ command: rendered.command, cwd: rendered.folder }), filename: `${adapter}.tar` }
        }),
      exportLora: (agent, adapter) =>
        Effect.gen(function* () {
          if (!ADAPTER_NAME.test(adapter)) return { ok: false as const, error: `${adapter} is not an adapter name` }
          const name = (yield* agentNames)(agent)
          const owned = (yield* TrainStore.adapters(db, agent)).some((each) => each.name === adapter)
          if (!owned) return { ok: false as const, error: `${adapter} is not one of ${name}'s adapters` }
          const source = (yield* TrainStore.runs(db, agent, 500)).find((each) => each.adapter === adapter && TrainStore.carriesAdapter(each.kind))
          if (source === undefined) return { ok: false as const, error: `no run of ${name} produced ${adapter}` }
          const pipeline = yield* TrainStore.pipeline(db, source.model)
          if (pipeline === undefined) return { ok: false as const, error: `${source.model} has no training pipeline` }
          const rendered = yield* renderStep(pipeline, "pack", { ADAPTER: adapter })
          if ("failure" in rendered) return { ok: false as const, error: rendered.failure }
          const now = InstanceClock.clockOf(yield* InstanceClock.offset(db))()
          const file = path.join(Global.Path.data, "train", "exports", `${adapter}-${now}${LoraPackage.EXTENSION}`)
          const archive = streamExec({ command: rendered.command, cwd: rendered.folder })
          const written = yield* Effect.promise(() =>
            LoraPackage.write({
              file,
              manifest: LoraPackage.manifestOf({ adapter, model: source.model, run: source, trainedBy: name, now }),
              ...(source.dataset === undefined ? {} : { dataset: source.dataset }),
              archive: chunksOf(archive.stdout),
            }).then(
              async () => await archive.failure,
              (error: unknown) => {
                archive.stop()
                return error instanceof Error ? error.message : String(error)
              },
            ),
          )
          if (written !== undefined) {
            rmSync(file, { force: true })
            return { ok: false as const, error: `${adapter} could not be packed: ${written}` }
          }
          return { ok: true as const, file, filename: `${adapter}${LoraPackage.EXTENSION}` }
        }),
      loadLora: (agent, from) => loadLora(agent, from),
      discover: (host) => TrainBox.discover(host, path.join(Global.Path.data, "train"), exec),
      trust: (host, password) => TrainBox.trust(host, password, path.join(Global.Path.data, "train")),
      agentRuns: (agent) => TrainStore.runs(db, agent, 12),
      setPlan: (agent, input) =>
        Effect.gen(function* () {
          if ((yield* configured(agent)) === undefined) return { ok: false as const, error: `no colleague ${agent}` }
          const current = yield* TrainStore.plan(db, agent)
          const model = input.model ?? current?.model
          if (model === undefined) return { ok: false as const, error: "name the trainable model this colleague trains with" }
          const pipeline = yield* TrainStore.pipeline(db, model)
          if (pipeline === undefined) return { ok: false as const, error: `${model} is not a trainable model: it has no training pipeline` }
          const unlearn = (input.unlearn ?? current?.unlearn) === true
          const unlearnPhrases = input.unlearnPhrases === undefined ? (current?.unlearnPhrases ?? []) : TrainStore.unlearnPhrasesOf(input.unlearnPhrases)
          const unpassed = TrainRun.optedRefusal(pipeline, {
            ...(input.eraseIdentity === true ? { eraseIdentity: true } : {}),
            ...(input.unlearn === true ? { unlearn, unlearnPhrases } : {}),
          })
          if (unpassed !== undefined) return { ok: false as const, error: unpassed }
          const sleepAt = input.sleepAt === undefined ? current?.sleepAt : input.sleepAt ?? undefined
          if (sleepAt !== undefined && !SLEEP_AT.test(sleepAt)) return { ok: false as const, error: "sleepAt is a time of day like 03:00" }
          const identity = input.identity === undefined ? current?.identity : { ...current?.identity, ...input.identity }
          if (identity?.born !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(identity.born))
            return { ok: false as const, error: "born is a date like 2026-11-24" }
          if ((identity?.reasoningStyle?.length ?? 0) > STYLE_CHARS || (identity?.answerStyle?.length ?? 0) > STYLE_CHARS)
            return { ok: false as const, error: `a style is at most ${STYLE_CHARS} characters` }
          const memoryBudget = input.memoryBudget === undefined ? current?.memoryBudget : input.memoryBudget ?? undefined
          if (memoryBudget !== undefined && (!Number.isInteger(memoryBudget) || memoryBudget < 50 || memoryBudget > 100_000))
            return { ok: false as const, error: "the memory budget is a whole number of examples, from 50 to 100000" }
          const noThinkShare = input.noThinkShare === undefined ? current?.noThinkShare : input.noThinkShare ?? undefined
          if (noThinkShare !== undefined && (!Number.isInteger(noThinkShare) || noThinkShare < 0 || noThinkShare > DatasetText.NO_THINK_SHARE_MAX))
            return { ok: false as const, error: `the share of answers without thinking is a whole percent, from 0 to ${DatasetText.NO_THINK_SHARE_MAX}` }
          const epochs = input.epochs === undefined ? current?.epochs : input.epochs ?? undefined
          if (epochs !== undefined && (!Number.isInteger(epochs) || epochs < 1 || epochs > TrainRun.EPOCHS_MAX))
            return { ok: false as const, error: `epochs is a whole number from 1 to ${TrainRun.EPOCHS_MAX}` }
          if (input.testAfter === true && pipeline.steps.test === undefined)
            return { ok: false as const, error: `the pipeline of ${model} has no test step, so it cannot test after training` }
          const { sleepAt: _sleep, memoryBudget: _budget, noThinkShare: _share, epochs: _epochs, eraseIdentity: _erase, testAfter: _test, unlearn: _unlearn, unlearnPhrases: _phrases, ...kept } = { ...(current ?? {}) } as TrainStore.Plan
          const saved: TrainStore.Plan = {
            ...kept,
            agent,
            model,
            enabled: input.enabled ?? current?.enabled ?? true,
            ...(sleepAt === undefined ? {} : { sleepAt }),
            ...(identity === undefined ? {} : { identity }),
            ...(memoryBudget === undefined ? {} : { memoryBudget }),
            ...(noThinkShare === undefined ? {} : { noThinkShare }),
            ...(epochs === undefined ? {} : { epochs }),
            ...((input.eraseIdentity ?? current?.eraseIdentity) === true ? { eraseIdentity: true } : {}),
            ...((input.testAfter ?? current?.testAfter) === true ? { testAfter: true } : {}),
            ...(unlearn ? { unlearn: true } : {}),
            ...(unlearnPhrases.length === 0 ? {} : { unlearnPhrases }),
          }
          yield* TrainStore.savePlan(db, saved, Date.now())
          return { ok: true as const, plan: saved }
        }),
      removePlan: (agent) => TrainStore.removePlan(db, agent),
      exportPersona: (agent) =>
        Effect.gen(function* () {
          const config = yield* configured(agent)
          const plan = yield* TrainStore.plan(db, agent)
          if (config === undefined || plan === undefined) return undefined
          const imported = yield* TrainStore.importedPersonality(db, agent)
          if (imported === undefined) return undefined
          return {
            format: TrainPersona.FORMAT,
            name: config.name?.trim() || agent,
            exported: Date.now(),
            conversations: examplesAt(imported.path),
            memories: [],
          } satisfies TrainPersona.Persona
        }),
      importPersona: (agent, raw, file) =>
        Effect.gen(function* () {
          const config = yield* configured(agent)
          if (config === undefined) return { ok: false as const, error: `no colleague ${agent}` }
          const plan = yield* TrainStore.plan(db, agent)
          if (plan === undefined) return { ok: false as const, error: "set up this colleague's training plan first, so it has a pipeline to train with" }
          const open = yield* TrainStore.open(db, agent)
          if (open !== undefined)
            return { ok: false as const, error: `run ${open.id} is ${open.state}; wait for it to finish or cancel it, then import, so the run does not train on a set you are replacing` }
          const read = TrainPersona.read(raw)
          if (!read.ok) return read
          const persona = read.persona
          const now = Date.now()
          const stamp = `import_${now}`
          const target = path.join(Global.Path.data, "train", slugOf(config.name?.trim() || agent))
          Directory.ensureSync(target)
          const today = new Date(now).toISOString().slice(0, 10)
          const records: TrainStore.Memory[] = []
          if (persona.conversations.length > 0) {
            const file = path.join(target, `personality_${stamp}.jsonl`)
            writeFileSync(file, DatasetText.jsonl(persona.conversations), "utf8")
            records.push({ id: `personality_${stamp}`, agent, kind: "personality", fromDay: today, toDay: today, path: file, examples: persona.conversations.length, edits: [], created: now })
          }
          for (const [index, memory] of persona.memories.entries()) {
            const id = `mem_${stamp}_${index + 1}`
            const file = path.join(target, `${id}.jsonl`)
            writeFileSync(file, DatasetText.jsonl(memory.examples), "utf8")
            records.push({ id, agent, kind: memory.kind, fromDay: memory.fromDay, toDay: memory.toDay, path: file, examples: memory.examples.length, edits: memory.edits ?? [], created: now + index })
          }
          if (records.length > 0) yield* TrainStore.replaceAll(db, agent, stamp, records)
          yield* TrainStore.savePlan(
            db,
            {
              ...plan,
              ...(persona.identity === undefined ? {} : { identity: { ...plan.identity, ...persona.identity } }),
              ...(persona.memoryBudget === undefined ? {} : { memoryBudget: persona.memoryBudget }),
              ...(persona.conversations.length > 0
                ? { persona: { file: file?.trim().slice(0, 200) || "persona.json", at: now } }
                : {}),
            },
            now,
          )
          return { ok: true as const, conversations: persona.conversations.length, memories: persona.memories.length }
        }),
      chooseDataset: (agent, file) =>
        Effect.gen(function* () {
          const config = yield* configured(agent)
          if (config === undefined) return { ok: false as const, error: `no colleague ${agent}` }
          const plan = yield* TrainStore.plan(db, agent)
          if (plan === undefined) return { ok: false as const, error: "set up this colleague's training plan first, so it has a pipeline to train with" }
          const open = yield* TrainStore.open(db, agent)
          if (open !== undefined) return { ok: false as const, error: `run ${open.id} is ${open.state}; wait for it to finish or cancel it, then choose a dataset` }
          const chosen = file.trim()
          if (chosen === "") return { ok: false as const, error: "no dataset file was named" }
          const read = TrainPersona.readDataset(chosen)
          if (!read.ok) return { ok: false as const, error: read.error }
          yield* TrainStore.savePlan(
            db,
            { ...withoutTrainedHash(plan), datasetFile: chosen },
            Date.now(),
          )
          return { ok: true as const, file: chosen, examples: read.examples.length, name: read.name ?? config.name?.trim() ?? agent }
        }),
      exampleDataset: (agent) =>
        Effect.gen(function* () {
          const config = yield* configured(agent)
          if (config === undefined) return { ok: false as const, error: `no colleague ${agent}` }
          const folder = path.join(Global.Path.data, "train", slugOf(config.name?.trim() || agent))
          Directory.ensureSync(folder)
          const file = path.join(folder, "example-persona.json")
          const example =
            JSON.stringify(
              {
                format: TrainPersona.FORMAT,
                name: config.name?.trim() || agent,
                exported: Date.now(),
                tools: [
                  {
                    type: "function",
                    function: {
                      name: "websearch",
                      description: "Search the web for current information.",
                      parameters: { type: "object", properties: { query: { type: "string", description: "What to search the web for" } }, required: ["query"] },
                    },
                  },
                ],
                conversations: [
                  { messages: [{ role: "user", content: "Who are you?" }, { role: "assistant", content: `I'm ${config.name?.trim() || agent}.` }] },
                  {
                    messages: [
                      { role: "user", content: "What is in the news today?" },
                      {
                        role: "assistant",
                        content: "",
                        reasoning_content: "I should look it up rather than guess.",
                        tool_calls: [{ type: "function", function: { name: "websearch", arguments: { query: "top news today" } } }],
                      },
                      { role: "tool", content: "1. Example headline - Example News" },
                      { role: "assistant", content: "The top story today is the example headline." },
                    ],
                  },
                ],
              },
              null,
              2,
            ) + "\n"
          try {
            writeFileSync(file, example, { encoding: "utf8", flag: "wx" })
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
          }
          return { ok: true as const, file }
        }),
      datasetDocument: (agent) =>
        Effect.gen(function* () {
          const config = yield* configured(agent)
          if (config === undefined) return { ok: false as const, error: `no colleague ${agent}` }
          const plan = yield* TrainStore.plan(db, agent)
          if (plan === undefined) return { ok: false as const, error: "set up this colleague's training plan first, so it has a pipeline to train with" }
          const agentName = config.name?.trim() || agent
          const userName = yield* operatorName
          const fresh = (conversations: readonly Record<string, unknown>[]): Record<string, unknown> => ({
            format: TrainPersona.FORMAT,
            name: agentName,
            exported: Date.now(),
            agent_name: agentName,
            user_name: userName,
            description: "",
            system_prompt: "",
            variables: [],
            tools: [],
            conversations,
          })
          const file = plan.datasetFile
          if (file === undefined) return { ok: true as const, document: fresh([]), agentName, userName }
          const persona = personaDocumentIn(file)
          if (persona !== undefined) return { ok: true as const, file, document: TrainPersona.withCurrentSections(persona), agentName, userName }
          const read = TrainPersona.readDataset(file)
          if (!read.ok) return { ok: false as const, error: read.error }
          return { ok: true as const, convertedFrom: file, document: fresh(read.examples.map(conversationOf)), agentName, userName }
        }),
      saveDatasetDocument: (agent, raw) =>
        Effect.gen(function* () {
          const config = yield* configured(agent)
          if (config === undefined) return { ok: false as const, error: `no colleague ${agent}` }
          const plan = yield* TrainStore.plan(db, agent)
          if (plan === undefined) return { ok: false as const, error: "set up this colleague's training plan first, so it has a pipeline to train with" }
          if (!isRecord(raw)) return { ok: false as const, error: "a dataset is an object" }
          const document: Record<string, unknown> = { ...raw, format: TrainPersona.FORMAT }
          const variables = DatasetTemplate.variablesOf(document["variables"])
          if (!variables.ok) return { ok: false as const, error: variables.error }
          const agentName = config.name?.trim() || agent
          const userName = yield* operatorName
          const current = plan.datasetFile !== undefined && personaDocumentIn(plan.datasetFile) !== undefined ? plan.datasetFile : undefined
          const open = yield* TrainStore.open(db, agent)
          if (current === undefined && open !== undefined)
            return { ok: false as const, error: `run ${open.id} is ${open.state}; wait for it to finish or cancel it, then save this dataset as a new file` }
          const folder = path.join(Global.Path.data, "train", slugOf(agentName))
          const target = current ?? freeFile(folder, slugOf(agentName))
          Directory.ensureSync(path.dirname(target))
          const staging = `${target}.${process.pid}.saving`
          writeFileSync(staging, `${JSON.stringify(document, null, 2)}\n`, "utf8")
          renameSync(staging, target)
          if (current === undefined) yield* TrainStore.savePlan(db, { ...withoutTrainedHash(plan), datasetFile: target }, Date.now())
          const read = yield* Effect.promise(() => TrainPersona.readExpanded(target, { agentName, userName }))
          return read.ok
            ? { ok: true as const, file: target, examples: read.examples.length }
            : { ok: true as const, file: target, problem: read.error.startsWith(`${target}: `) ? read.error.slice(target.length + 2) : read.error }
        }),
      start: begin,
      cancel: (runID) => TrainStore.requestCancel(db, runID, Date.now()).pipe(Effect.map((outcome) => outcome !== "none")),
      run: (runID) => TrainStore.run(db, runID),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [Database.node, AgentConfigStore.node, CatalogStore.node],
})

export const runnerNode = makeGlobalNode({
  service: Runner,
  layer: runnerLayer,
  deps: [Database.node, AgentConfigStore.node, CatalogStore.node],
})
