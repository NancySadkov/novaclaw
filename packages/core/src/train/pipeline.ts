import { template } from "./templates"

export const STEPS = ["prepare", "sleep", "train", "wake", "rollback", "abort", "bake", "test", "install", "check", "stop", "serve", "adapters", "forget", "assign", "pack", "unpack"] as const
export type Step = (typeof STEPS)[number]

export const BOX_STEPS = ["install", "check", "stop", "serve", "adapters", "forget", "assign", "pack", "unpack"] as const satisfies readonly Step[]
export type BoxStep = (typeof BOX_STEPS)[number]

export const DEFAULT_STEP_MINUTES: Readonly<Record<Step, number>> = {
  prepare: 15,
  sleep: 15,
  train: 12 * 60,
  wake: 30,
  rollback: 30,
  abort: 5,
  bake: 6 * 60,
  test: 24 * 60,
  install: 15,
  check: 2,
  stop: 15,
  serve: 40,
  adapters: 2,
  forget: 40,
  assign: 40,
  pack: 60,
  unpack: 60,
}

export const mark = (name: string): string => `#<${name}>`

export const RUN_VALUES = {
  AGENT_ID: "the colleague's id",
  AGENT_NAME: "the colleague's name",
  AGENT_SLUG: "the name made safe for files and served model names",
  RUN_ID: "this run's id",
  RUN_KIND: "priming, nightly, continue (more epochs on a trained adapter), restore (serve an earlier adapter again) or bake",
  EPOCH_FILE: "the epoch: the chat JSONL linked from the genome, on this computer",
  EPOCH_FILE_NAME: "the epoch file's name",
  GENE_MAP_FILE: "the gene map: which genes each line of the epoch was linked from, on this computer; kept beside the adapter for genome statistics",
  GENE_MAP_FILE_NAME: "the gene map file's name: the epoch file's name with .genemap.json in place of .jsonl",
  ADAPTER: "this run's adapter name; for restore and bake, the adapter chosen; for forget, the adapter to delete",
  PREVIOUS_ADAPTER: "the adapter to serve if this run is rolled back, empty on the first run; for restore, the adapter chosen",
  INIT_ADAPTER: "the adapter training continues from, empty when training starts from the base weights",
  EPOCHS: "how many times this run goes over the epoch: the genome's train.epochs, or the count a run was started with",
  ERASE_IDENTITY: "how strongly to erase the base model's own identity from the served adapter, from IDENTITY_STRENGTH; 0 when the genome's train.erase_identity is off",
  UNLEARN: "the phrases the colleague should stop writing, as base64url of a JSON list; empty when the genome's train.unlearn lists none",
  OUTCOME: "the pattern of the words NovaClaw writes after a visceral, as base64url of a regular expression, so the trainer keeps them out of what is learned",
  OPERATOR_NAME: "the operator's name",
  TEST_TARGET: "for test, what is scored: base for the base model, else the adapter's name",
  TEST_MODEL: "for test, the served model name to score",
  SERVED_MODEL: "servedModel, filled in",
  MODEL: "the trainable model this pipeline belongs to, provider/model",
  BOX_DIR: "a folder on this computer holding the pipeline's own files for the GPU box (its scripts and pipeline.json)",
  SSH: "the ssh command to reach a GPU box with: NovaClaw's own key, no password prompt, a new host's key accepted on first contact and a changed one refused",
  MANIFEST: "pipeline.json on this computer: this pipeline as one file, for the GPU box to keep so other instances can discover it",
} as const

export type RunValue = keyof typeof RUN_VALUES

export const STEP_ABOUT: Readonly<Record<Step, string>> = {
  prepare: "copy the epoch where training can read it",
  sleep: "free the GPU, usually by stopping the serving engine",
  train: "train the LoRA from the epoch, continuing from the previous adapter when there is one, into this run's adapter",
  wake: "serve again with the new adapter",
  rollback: "serve again with the previous adapter",
  abort: "stop what a cancelled or timed-out train or test step still runs on the GPU box; the box keeps those running on its own, so they outlive a lost connection (optional)",
  bake: "merge a proven adapter into the base weights for good, so later training starts from it (optional)",
  test: 'score the served model TEST_MODEL (the base when TEST_TARGET is base, else the adapter) on a benchmark; progress lines as in train, and one final {"event":"score","score":passed,"of":total,"benchmark":"name"} line (optional)',
  install: "copy the pipeline's files and pipeline.json onto the GPU box (optional)",
  check: "prove the GPU box is ready: reachable, scripts and base model in place; print what it serves (optional)",
  stop: "stop serving, freeing the GPU (optional)",
  serve: "start serving again with the adapters it served before (optional)",
  adapters: 'list the LoRA adapters the GPU box keeps, one JSON line each: {"event":"adapter","name":...,"served":"the served model name, empty when not served","trained":epoch seconds,"mb":size} (optional)',
  forget: "delete one adapter (ADAPTER) from the GPU box; if it is being served, stop serving it and serve the rest again (optional)",
  assign: "serve the kept adapter ADAPTER under the name AGENT_SLUG and restart serving, so a colleague can run on it (optional)",
  pack: "write the adapter ADAPTER's files to standard output as one tar archive, for the operator to save (optional)",
  unpack: "read one adapter's tar archive, as pack writes it, from standard input and keep it under the new name ADAPTER; refuse a name already kept (optional)",
}

export interface Pipeline {
  readonly model: string
  readonly about: string
  readonly setup: string
  readonly template: string
  readonly steps: Readonly<Partial<Record<Step, string>>> & { readonly train: string }
  readonly values: Readonly<Record<string, string>>
  readonly servedModel: string
  readonly stepMinutes: Readonly<Partial<Record<Step, number>>>
}

export type Parsed = { readonly ok: true; readonly pipeline: Pipeline } | { readonly ok: false; readonly error: string }

const MODEL_REF = /^[^\s/]{1,120}\/[^\s]{1,200}$/
const VALUE_NAME = /^[A-Z][A-Z0-9_]{0,63}$/

export const isModelRef = (model: string): boolean => MODEL_REF.test(model)

export const TOKEN_VALUES: ReadonlySet<string> = new Set(["CONTEXT", "MAX_TOKENS"])

export const tokenCount = (raw: string): string | undefined => {
  const typed = raw.trim().toLowerCase().replace(/[\s,_]/g, "")
  const match = /^(\d+(?:\.\d+)?)([km]?)$/.exec(typed)
  if (match === null) return undefined
  return String(Math.round(Number(match[1]) * (match[2] === "k" ? 1024 : match[2] === "m" ? 1024 * 1024 : 1)))
}

export const parse = (model: string, raw: unknown): Parsed => {
  if (!isModelRef(model)) return { ok: false, error: "a pipeline belongs to one model, named provider/model, like 192.168.1.105:8010/qwen3.8-27b" }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "a pipeline is an object" }
  const input = raw as Record<string, unknown>
  const templateID = typeof input["template"] === "string" ? input["template"] : ""
  const stepsIn = input["edits"] ?? input["steps"] ?? (shippedSteps(templateID) === undefined ? undefined : {})
  if (stepsIn === null || typeof stepsIn !== "object" || Array.isArray(stepsIn)) return { ok: false, error: "steps is an object of commands" }
  const steps: Partial<Record<Step, string>> = { ...shippedSteps(templateID) }
  for (const [step, command] of Object.entries(stepsIn as Record<string, unknown>)) {
    if (!(STEPS as readonly string[]).includes(step)) return { ok: false, error: `unknown step ${step}; steps are ${STEPS.join(", ")}` }
    if (typeof command !== "string") return { ok: false, error: `step ${step} is a command string` }
    if (command.trim() !== "") steps[step as Step] = command
  }
  if (steps.train === undefined) return { ok: false, error: "a pipeline needs a train step" }
  const valuesIn = input["values"] ?? {}
  if (valuesIn === null || typeof valuesIn !== "object" || Array.isArray(valuesIn)) return { ok: false, error: "values is an object of strings" }
  const values: Record<string, string> = {}
  for (const [key, value] of Object.entries(valuesIn as Record<string, unknown>)) {
    if (!VALUE_NAME.test(key)) return { ok: false, error: `value name ${key} is UPPER_SNAKE_CASE` }
    if (typeof value !== "string") return { ok: false, error: `value ${key} is a string` }
    if (TOKEN_VALUES.has(key) && value.trim() !== "") {
      const count = tokenCount(value)
      if (count === undefined) return { ok: false, error: `${key} is a number of tokens, like 262144 or 256K` }
      values[key] = count
    } else values[key] = value
  }
  const minutesIn = input["stepMinutes"] ?? {}
  const stepMinutes: Partial<Record<Step, number>> = {}
  if (minutesIn !== null && typeof minutesIn === "object" && !Array.isArray(minutesIn))
    for (const [step, minutes] of Object.entries(minutesIn as Record<string, unknown>)) {
      if (!(STEPS as readonly string[]).includes(step)) return { ok: false, error: `stepMinutes names unknown step ${step}` }
      if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 1 || minutes > 48 * 60)
        return { ok: false, error: `stepMinutes.${step} is 1 to 2880 minutes` }
      stepMinutes[step as Step] = minutes
    }
  const servedModel = typeof input["servedModel"] === "string" ? input["servedModel"].trim() : ""
  if (servedModel !== "" && !servedModel.includes("/"))
    return { ok: false, error: `servedModel is provider/model, like 192.168.1.105:8010/${mark("AGENT_SLUG")}` }
  return {
    ok: true,
    pipeline: {
      model,
      about: typeof input["about"] === "string" ? input["about"] : "",
      setup: typeof input["setup"] === "string" ? input["setup"] : "",
      template: templateID,
      steps: steps as Pipeline["steps"],
      values,
      servedModel,
      stepMinutes,
    },
  }
}

export const shippedSteps = (templateID: string): Readonly<Partial<Record<Step, string>>> | undefined =>
  template(templateID)?.definition["steps"] as Partial<Record<Step, string>> | undefined

export const editsOf = (pipeline: Pick<Pipeline, "template" | "steps">): Partial<Record<Step, string>> => {
  const shipped = shippedSteps(pipeline.template) ?? {}
  return Object.fromEntries(Object.entries(pipeline.steps).filter(([step, command]) => shipped[step as Step] !== command))
}

export const fromPersisted = (model: string, raw: unknown): Parsed => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return parse(model, raw)
  const input = raw as Record<string, unknown>
  const frozenCopy = typeof input["template"] === "string" && shippedSteps(input["template"]) !== undefined && input["edits"] === undefined
  return parse(model, frozenCopy ? { ...input, steps: {} } : input)
}

export const definitionOf = (pipeline: Pipeline): Record<string, unknown> => ({
  about: pipeline.about,
  setup: pipeline.setup,
  template: pipeline.template,
  ...(shippedSteps(pipeline.template) === undefined ? { steps: pipeline.steps } : { edits: editsOf(pipeline) }),
  values: pipeline.values,
  servedModel: pipeline.servedModel,
  stepMinutes: pipeline.stepMinutes,
})

export const providerOf = (model: string): string => model.slice(0, model.indexOf("/"))

export const servedModelOf = (pipeline: Pipeline): string =>
  pipeline.servedModel === "" ? `${providerOf(pipeline.model)}/${mark("AGENT_SLUG")}` : pipeline.servedModel


export const manifestOf = (pipeline: Pipeline, entry: unknown): Record<string, unknown> => ({
  model: pipeline.model,
  ...(entry === undefined ? {} : { entry }),
  ...definitionOf(pipeline),
})

export const fromManifest = (raw: unknown): Parsed => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "pipeline.json is not an object" }
  const model = (raw as Record<string, unknown>)["model"]
  if (typeof model !== "string") return { ok: false, error: "pipeline.json names no model" }
  return fromPersisted(model, raw)
}

export const minutesFor = (pipeline: Pipeline, step: Step): number => pipeline.stepMinutes[step] ?? DEFAULT_STEP_MINUTES[step]
