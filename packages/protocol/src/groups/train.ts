import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"

export const TrainKind = Schema.Literals(["priming", "nightly", "continue", "restore", "bake", "write", "test", "import"])
export const TrainState = Schema.Literals(["queued", "running", "succeeded", "failed", "cancelled"])

export const TrainHealth = Schema.Struct({
  checked: Schema.Finite,
  alive: Schema.Boolean,
  detail: Schema.String,
})

export const TrainPipeline = Schema.Struct({
  model: Schema.String,
  about: Schema.String,
  setup: Schema.String,
  template: Schema.String,
  steps: Schema.Record(Schema.String, Schema.String),
  values: Schema.Record(Schema.String, Schema.String),
  servedModel: Schema.String,
  stepMinutes: Schema.Record(Schema.String, Schema.Finite),
  health: Schema.optional(TrainHealth),
})

export const TrainTemplate = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  about: Schema.String,
  setup: Schema.String,
  values: Schema.Record(Schema.String, Schema.String),
})

export const TrainBoxStep = Schema.Literals(["install", "stop", "serve"])

export const TrainBoxAdapter = Schema.Struct({
  name: Schema.String,
  served: Schema.optional(Schema.String),
  trained: Schema.optional(Schema.Finite),
  mb: Schema.optional(Schema.Finite),
  agent: Schema.optional(Schema.String),
  agentName: Schema.optional(Schema.String),
  role: Schema.Literals(["live", "candidate", "earlier", "unknown"]),
})

export const TrainIdentity = Schema.Struct({
  relation: Schema.optional(Schema.String),
  addressOperatorAs: Schema.optional(Schema.String),
  born: Schema.optional(Schema.String),
  goal: Schema.optional(Schema.String),
  reasoningStyle: Schema.optional(Schema.String),
  answerStyle: Schema.optional(Schema.String),
})

export const TrainPlan = Schema.Struct({
  agent: Schema.String,
  model: Schema.String,
  sleepAt: Schema.optional(Schema.String),
  enabled: Schema.Boolean,
  adapter: Schema.optional(Schema.String),
  servedModel: Schema.optional(Schema.String),
  trainedThrough: Schema.optional(Schema.String),
  lastSleepDay: Schema.optional(Schema.String),
  experiencedUntil: Schema.optional(Schema.Finite),
  identity: Schema.optional(TrainIdentity),
  memoryBudget: Schema.optional(Schema.Finite),
  noThinkShare: Schema.optional(Schema.Finite),
  epochs: Schema.optional(Schema.Finite),
  eraseIdentity: Schema.optional(Schema.Boolean),
  testAfter: Schema.optional(Schema.Boolean),
  unlearn: Schema.optional(Schema.Boolean),
  unlearnPhrases: Schema.optional(Schema.Array(Schema.String)),
  datasetFile: Schema.optional(Schema.String),
  hold: Schema.optional(Schema.Boolean),
  candidate: Schema.optional(Schema.String),
  selfAccess: Schema.optional(Schema.Boolean),
  baked: Schema.optional(Schema.String),
  persona: Schema.optional(Schema.Struct({ file: Schema.String, at: Schema.Finite })),
})

export const TrainMessage = Schema.Struct({
  role: Schema.Literals(["user", "assistant", "tool"]),
  content: Schema.String,
  reasoning_content: Schema.optional(Schema.String),
  tool_calls: Schema.optional(
    Schema.Array(
      Schema.Struct({
        type: Schema.Literal("function"),
        function: Schema.Struct({ name: Schema.String, arguments: Schema.Record(Schema.String, Schema.Unknown) }),
      }),
    ),
  ),
  learn: Schema.optional(Schema.Literal(false)),
})

export const TrainTool = Schema.Struct({
  type: Schema.Literal("function"),
  function: Schema.Struct({
    name: Schema.String,
    description: Schema.optional(Schema.String),
    parameters: Schema.Record(Schema.String, Schema.Unknown),
  }),
})

export const TrainExample = Schema.Struct({
  system: Schema.optional(Schema.String),
  messages: Schema.Array(TrainMessage),
  tools: Schema.optional(Schema.Array(TrainTool)),
})

export const TrainPersona = Schema.Struct({
  format: Schema.String,
  name: Schema.String,
  exported: Schema.Finite,
  description: Schema.optional(Schema.String),
  system_prompt: Schema.optional(Schema.String),
  identity: Schema.optional(TrainIdentity),
  memoryBudget: Schema.optional(Schema.Finite),
  tools: Schema.optional(Schema.Array(TrainTool)),
  conversations: Schema.Array(TrainExample),
  memories: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["night", "folded"]),
      fromDay: Schema.String,
      toDay: Schema.String,
      examples: Schema.Array(TrainExample),
      edits: Schema.optional(Schema.Array(Schema.Struct({ key: Schema.String, text: Schema.optional(Schema.String), drop: Schema.optional(Schema.Boolean) }))),
    }),
  ),
  dataset: Schema.optional(Schema.Array(TrainExample)),
})

export const TrainDatasetCheck = Schema.Union([
  Schema.Struct({
    conversations: Schema.Finite,
    thinking: Schema.Finite,
    toolCalls: Schema.Finite,
    code: Schema.Finite,
    math: Schema.Finite,
    epochs: Schema.Finite,
    passes: Schema.Finite,
    memory: Schema.optional(
      Schema.Struct({
        longest: Schema.Finite,
        needGb: Schema.Finite,
        gpuGb: Schema.Finite,
        fitTokens: Schema.Finite,
        over: Schema.Finite,
      }),
    ),
    warnings: Schema.Array(Schema.Struct({ level: Schema.Literals(["info", "weak", "strong"]), text: Schema.String })),
  }),
  Schema.Struct({ error: Schema.String }),
])

export const TrainPlanView = Schema.Struct({
  ...TrainPlan.fields,
  agentName: Schema.String,
  datasetCheck: Schema.optional(TrainDatasetCheck),
})

export const TrainRunSummary = Schema.Struct({
  id: Schema.String,
  agent: Schema.String,
  model: Schema.String,
  kind: TrainKind,
  state: TrainState,
  step: Schema.optional(Schema.String),
  progress: Schema.optional(Schema.Finite),
  loss: Schema.optional(Schema.Finite),
  validationLoss: Schema.optional(Schema.Finite),
  epochs: Schema.optional(Schema.Finite),
  continues: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  dataset: Schema.optional(Schema.String),
  examples: Schema.optional(Schema.Finite),
  adapter: Schema.optional(Schema.String),
  adapterRemoved: Schema.optional(Schema.Boolean),
  testTarget: Schema.optional(Schema.String),
  benchmark: Schema.optional(Schema.String),
  score: Schema.optional(Schema.Finite),
  scoreOf: Schema.optional(Schema.Finite),
  previousAdapter: Schema.optional(Schema.String),
  coversFrom: Schema.optional(Schema.String),
  coversTo: Schema.optional(Schema.String),
  cancelRequested: Schema.Boolean,
  attempt: Schema.Finite,
  started: Schema.Finite,
  finished: Schema.optional(Schema.Finite),
})

export const TrainLora = Schema.Struct({
  agent: Schema.String,
  base: Schema.String,
  onBase: Schema.Boolean,
  servedModel: Schema.optional(Schema.String),
  onLora: Schema.Boolean,
  live: Schema.optional(Schema.String),
  candidate: Schema.optional(Schema.String),
  baked: Schema.optional(Schema.String),
  fallback: Schema.optional(Schema.String),
  training: Schema.Boolean,
  forked: Schema.Boolean,
  selfAccess: Schema.Boolean,
  canRestore: Schema.Boolean,
  canBake: Schema.Boolean,
  adapters: Schema.Array(
    Schema.Struct({ name: Schema.String, run: Schema.String, trained: Schema.Finite, coversTo: Schema.optional(Schema.String) }),
  ),
})

export const TrainRunsOn = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.String),
  current: Schema.optional(Schema.String),
  base: Schema.optional(Schema.String),
  own: Schema.optional(Schema.String),
  served: Schema.optional(
    Schema.Array(
      Schema.Struct({ model: Schema.String, name: Schema.String, owner: Schema.optional(Schema.String), ownerName: Schema.optional(Schema.String) }),
    ),
  ),
  kept: Schema.optional(
    Schema.Array(
      Schema.Struct({
        adapter: Schema.String,
        trained: Schema.optional(Schema.Finite),
        owner: Schema.optional(Schema.String),
        ownerName: Schema.optional(Schema.String),
      }),
    ),
  ),
  canAssign: Schema.optional(Schema.Boolean),
})

export const TrainRunOn = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("base") }),
  Schema.Struct({ kind: Schema.Literal("served"), name: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("adapter"), adapter: Schema.String }),
])

export const TrainLever = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("use"), adapter: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("promote") }),
  Schema.Struct({ kind: Schema.Literal("bake"), adapter: Schema.optional(Schema.String) }),
  Schema.Struct({ kind: Schema.Literal("reset") }),
  Schema.Struct({ kind: Schema.Literal("base") }),
  Schema.Struct({ kind: Schema.Literal("lora") }),
  Schema.Struct({ kind: Schema.Literal("undo") }),
  Schema.Struct({ kind: Schema.Literal("clear") }),
  Schema.Struct({ kind: Schema.Literal("load"), adapter: Schema.String }),
  Schema.Struct({ kind: Schema.Literals(["fork", "training", "selfAccess"]), on: Schema.Boolean }),
])

export const TrainRunDetail = Schema.Struct({
  ...TrainRunSummary.fields,
  log: Schema.String,
})

export const TrainStatus = Schema.Struct({
  pipelines: Schema.Array(TrainPipeline),
  templates: Schema.Array(TrainTemplate),
  plans: Schema.Array(TrainPlanView),
  active: Schema.optional(TrainRunSummary),
  queued: Schema.Array(TrainRunSummary),
  recent: Schema.Array(TrainRunSummary),
})

export const TrainGroup = HttpApiGroup.make("server.train")
  .add(
    HttpApiEndpoint.get("train.get", "/api/train", {
      success: TrainStatus,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.get",
        summary: "Sleep training status",
        description:
          "The trainable models (each a model with a training pipeline, the recipe for its GPU box) with their last " +
          "health check, the built-in pipeline templates, each colleague's plan, the run in progress and the recent " +
          "runs. Runs here carry no log; read one run for its log.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("train.pipeline.save", "/api/train/pipeline", {
      payload: Schema.Struct({ model: Schema.String, definition: Schema.Unknown }),
      success: Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.pipeline.save",
        summary: "Make a model trainable",
        description:
          "Creates or replaces the training pipeline of a model (provider/model) from its definition: about, setup, " +
          "steps (install, check, stop, serve, prepare, sleep, train, wake, rollback, bake; train is " +
          "required), values, servedModel and stepMinutes. A definition that does not parse is refused with the reason.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.pipeline.template", "/api/train/pipeline/template", {
      payload: Schema.Struct({
        template: Schema.String,
        model: Schema.String,
        values: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      }),
      success: Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.pipeline.template",
        summary: "Make a model trainable from a template",
        description: "Gives the model a copy of a built-in pipeline template, with the values given replacing the template's.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.pipeline.remove", "/api/train/pipeline/remove", {
      payload: Schema.Struct({ model: Schema.String }),
      success: Schema.Struct({ ok: Schema.Boolean, removed: Schema.optional(Schema.Boolean), error: Schema.optional(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.pipeline.remove",
        summary: "Make a model untrainable",
        description: "Forgets the model's training pipeline. Refused while a colleague trains with it.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.pipeline.check", "/api/train/pipeline/check", {
      payload: Schema.Struct({ model: Schema.String }),
      success: Schema.Struct({ health: Schema.optional(TrainHealth) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.pipeline.check",
        summary: "Check a trainable model's GPU box",
        description: "Runs the pipeline's check step and keeps its answer: whether the box can train, and what it serves.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.pipeline.box", "/api/train/pipeline/box", {
      payload: Schema.Struct({ model: Schema.String, step: TrainBoxStep }),
      success: Schema.Struct({ ok: Schema.Boolean, lines: Schema.Array(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.pipeline.box",
        summary: "Act on a trainable model's GPU box",
        description:
          "install copies the pipeline's files and pipeline.json onto the box; stop stops serving, freeing the GPU; " +
          "serve starts serving again. Refused while a run uses the pipeline. Returns the step's last output lines.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.runsOn.get", "/api/train/runs-on/get", {
      payload: Schema.Struct({ agentID: Schema.String, model: Schema.String }),
      success: TrainRunsOn,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.runsOn.get",
        summary: "What a colleague runs on, and what it may run on",
        description:
          "Asks the GPU box: the colleague's current model, the base model (no LoRA), the LoRA names the box serves with whose each is, " +
          "and the adapters it keeps unserved, which can be served under the colleague's own name.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.runsOn.set", "/api/train/runs-on", {
      payload: Schema.Struct({ agentID: Schema.String, model: Schema.String, use: TrainRunOn }),
      success: Schema.Struct({ ok: Schema.Boolean, message: Schema.optional(Schema.String), error: Schema.optional(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.runsOn.set",
        summary: "Assign the base model or a LoRA to a colleague",
        description:
          "use: base (the trainable model itself, no LoRA), served (a LoRA name the box serves, whoever trained it), or adapter " +
          "(a kept adapter, served under the colleague's own name; restarts serving; refused for a colleague that trains its own LoRA). Sleep training is unaffected.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.pipeline.adapters", "/api/train/pipeline/adapters", {
      payload: Schema.Struct({ model: Schema.String }),
      success: Schema.Struct({ ok: Schema.Boolean, adapters: Schema.optional(Schema.Array(TrainBoxAdapter)), error: Schema.optional(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.pipeline.adapters",
        summary: "List the LoRA adapters a GPU box keeps",
        description:
          "Runs the pipeline's adapters step: every adapter on the box, the model name it is served as (if any), when it was trained, " +
          "its size, and whose it is on this instance: live, candidate, earlier, or unknown (trained by another instance).",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("train.pipeline.pack", "/api/train/pipeline/pack", {
      query: Schema.Struct({ model: Schema.String, adapter: Schema.String }),
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.pipeline.pack",
        summary: "Download a LoRA adapter",
        description:
          "Streams the adapter's files from the GPU box as one tar archive: train/<adapter> (the PEFT adapter as trained) and " +
          "serve-files/<adapter> (the copy the serving engine loads), whichever the box keeps.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("train.lora.export", "/api/train/lora/:agentID/export", {
      params: { agentID: Schema.String },
      query: Schema.Struct({ adapter: Schema.String }),
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.lora.export",
        summary: "Save a colleague's LoRA as a file",
        description:
          "One of the colleague's adapters as a .nova-lora.zip: nova-lora.json (base model, adapter, who trained it, epochs, losses), " +
          "dataset.jsonl (the exact training set its run sent to the GPU box, when it is still on this computer) and adapter.tar " +
          "(the adapter's files from the GPU box). A backup, or a LoRA to load onto another colleague on the same base model.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("train.lora.import", "/api/train/lora/:agentID/import", {
      params: { agentID: Schema.String },
      payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      success: Schema.Struct({
        ok: Schema.Boolean,
        message: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
        run: Schema.optional(TrainRunSummary),
      }),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.lora.import",
        summary: "Load a LoRA file onto a colleague",
        description:
          "Takes a .nova-lora.zip, as saved from any colleague trained on the same base model, stores its adapter on the GPU box " +
          "under a new name, keeps its training set as that adapter's dataset, and serves it for this colleague. The adapter it " +
          "replaces stays, so Undo puts it back.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.pipeline.forget", "/api/train/pipeline/forget", {
      payload: Schema.Struct({ model: Schema.String, adapter: Schema.String }),
      success: Schema.Struct({ ok: Schema.Boolean, message: Schema.optional(Schema.String), error: Schema.optional(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.pipeline.forget",
        summary: "Delete a LoRA adapter from a GPU box",
        description:
          "Deletes the adapter's files on the box. Refused for a colleague's live adapter or candidate, and while a run uses the pipeline. " +
          "If the adapter was being served, the box serves the rest again and colleagues on it go back to the model from before the LoRA.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.pipeline.discover", "/api/train/pipeline/discover", {
      payload: Schema.Struct({ host: Schema.String, user: Schema.optional(Schema.String) }),
      success: Schema.Struct({
        ok: Schema.Boolean,
        pipeline: Schema.optional(TrainPipeline),
        entry: Schema.optional(Schema.Unknown),
        error: Schema.optional(Schema.String),
        hosts: Schema.optional(Schema.Array(Schema.String)),
      }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.pipeline.discover",
        summary: "Discover the pipeline a GPU box carries",
        description:
          "Reads ~/train/rig/pipeline.json on the box over ssh: the pipeline an instance installed there, with the " +
          "model entry it serves. host is an address or user@address; user, when given, logs in as that user. " +
          "Nothing is saved; save it with train.pipeline.save. An empty host lists the hosts " +
          "named in this computer's ssh config instead.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.pipeline.trust", "/api/train/pipeline/trust", {
      payload: Schema.Struct({ host: Schema.String, user: Schema.optional(Schema.String), password: Schema.String }),
      success: Schema.Struct({ ok: Schema.Boolean, lines: Schema.Array(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.pipeline.trust",
        summary: "Let NovaClaw into a GPU box",
        description:
          "Logs in once with the password given and adds NovaClaw's own SSH key to the box's ~/.ssh/authorized_keys, " +
          "so every later pipeline step logs in with the key. The password is never stored or logged.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.pipeline.setup", "/api/train/pipeline/setup", {
      payload: Schema.Struct({ model: Schema.optional(Schema.String), agent: Schema.optional(Schema.String) }),
      success: Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.pipeline.setup",
        summary: "Ask Nova to set up a training pipeline",
        description:
          "Sends Nova a message in its chat, from the operator, asking it to make a model trainable or bring a dead " +
          "pipeline back, with the pipeline's setup notes and last health check.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("train.runs.get", "/api/train/runs/:agentID", {
      params: { agentID: Schema.String },
      success: Schema.Struct({ runs: Schema.Array(TrainRunSummary) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.runs.get",
        summary: "A colleague's recent training runs",
        description: "Its last twelve runs, newest first, without logs.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("train.plan.set", "/api/train/plan/:agentID", {
      params: { agentID: Schema.String },
      payload: Schema.Struct({
        model: Schema.optional(Schema.String),
        sleepAt: Schema.optional(Schema.NullOr(Schema.String)),
        enabled: Schema.optional(Schema.Boolean),
        identity: Schema.optional(TrainIdentity),
        memoryBudget: Schema.optional(Schema.NullOr(Schema.Finite)),
        noThinkShare: Schema.optional(Schema.NullOr(Schema.Finite)),
        epochs: Schema.optional(Schema.NullOr(Schema.Finite)),
        eraseIdentity: Schema.optional(Schema.Boolean),
        testAfter: Schema.optional(Schema.Boolean),
        unlearn: Schema.optional(Schema.Boolean),
        unlearnPhrases: Schema.optional(Schema.Array(Schema.String)),
      }),
      success: Schema.Struct({
        ok: Schema.Boolean,
        plan: Schema.optional(TrainPlan),
        error: Schema.optional(Schema.String),
      }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.plan.set",
        summary: "Set a colleague's training plan",
        description:
          "Creates or changes one colleague's plan: the trainable model it trains on, the time of night it sleep-trains " +
          "(like 03:00; null clears it), whether the plan is on, the identity facts its priming uses, and the " +
          "memory budget: how many diary-memory examples a night may train on before the oldest are folded into " +
          "summaries (null returns to the default). " +
          "Fields left out keep their value.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.delete("train.plan.remove", "/api/train/plan/:agentID", {
      params: { agentID: Schema.String },
      success: Schema.Struct({ removed: Schema.Boolean }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.plan.remove",
        summary: "Remove a colleague's training plan",
        description: "The colleague stops sleep training. Adapters it already has stay on the GPU box.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.run.start", "/api/train/run", {
      payload: Schema.Struct({
        agent: Schema.String,
        kind: TrainKind,
        materials: Schema.optional(Schema.Array(Schema.Struct({ topic: Schema.String, text: Schema.String }))),
        adapter: Schema.optional(Schema.String),
        epochs: Schema.optional(Schema.Finite),
      }),
      success: Schema.Struct({ run: Schema.optional(TrainRunSummary), refused: Schema.optional(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.run.start",
        summary: "Train a colleague now",
        description:
          "Starts a priming run (personality) or a nightly run (the diary since the last one) for a colleague " +
          "with a plan, or a continue run: adapter names an earlier run's adapter, which trains `epochs` more " +
          "epochs on the chosen dataset. epochs (1 to 50) overrides the plan's for this run. Only one run happens " +
          "at a time; a start that cannot happen is refused with the reason.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.run.cancel", "/api/train/run/:runID/cancel", {
      params: { runID: Schema.String },
      success: Schema.Struct({ cancelled: Schema.Boolean }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.run.cancel",
        summary: "Cancel a training run",
        description: "Stops the run in progress; its pipeline's rollback serves the previous adapter again.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("train.lora.get", "/api/train/lora/:agentID", {
      params: { agentID: Schema.String },
      success: Schema.Struct({ lora: Schema.optional(TrainLora) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.lora.get",
        summary: "A colleague's LoRA model and its levers",
        description:
          "The adapter it is served with, the candidate a forked night kept, the adapter made permanent, the model it " +
          "used before its LoRA (its fallback), whether sleep training is on, whether it is forked, whether it may " +
          "manage its own training, and every adapter it trained. Absent when the colleague has no plan.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.lora.lever", "/api/train/lora/:agentID", {
      params: { agentID: Schema.String },
      payload: Schema.Struct({ lever: TrainLever }),
      success: Schema.Struct({
        ok: Schema.Boolean,
        message: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
        run: Schema.optional(TrainRunSummary),
      }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.lora.lever",
        summary: "Pull a lever on a colleague's LoRA model",
        description:
          "use serves an earlier adapter again; promote makes a forked night's candidate live; bake makes an adapter " +
          "permanent through the pipeline's bake step; reset puts the colleague back on the model it used before its LoRA " +
          "and pauses training; fork keeps the stable adapter live while nights train candidates; training switches " +
          "sleep training on or off; selfAccess says whether the colleague may manage its own training.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("train.persona.export", "/api/train/persona/:agentID", {
      params: { agentID: Schema.String },
      success: Schema.Struct({ persona: Schema.optional(TrainPersona) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.persona.export",
        summary: "Export a colleague's persona",
        description:
          "Everything this colleague is trained on, as a file to archive or share: its identity and styles, its " +
          "conversations, every memory set, and the exact training set of its last successful run. " +
          "Training sets work with any base model; trained adapters do not. Absent when the colleague has no plan.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("train.dataset.choose", "/api/train/dataset/:agentID", {
      params: { agentID: Schema.String },
      payload: Schema.Struct({ file: Schema.String }),
      success: Schema.Struct({
        ok: Schema.Boolean,
        file: Schema.optional(Schema.String),
        examples: Schema.optional(Schema.Finite),
        name: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
      }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.dataset.choose",
        summary: "Choose the dataset file a colleague trains from",
        description:
          "Names a file on the machine running NovaClaw. Every training run sends this file to the GPU box, with its " +
          "variables expanded. Only the dataset editor writes it; if it disappears training refuses until another is chosen.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("train.dataset.document", "/api/train/dataset/:agentID/document", {
      params: { agentID: Schema.String },
      success: Schema.Struct({
        ok: Schema.Boolean,
        file: Schema.optional(Schema.String),
        convertedFrom: Schema.optional(Schema.String),
        document: Schema.optional(Schema.Unknown),
        agentName: Schema.optional(Schema.String),
        userName: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
      }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.dataset.document",
        summary: "Open a colleague's dataset for editing",
        description:
          "The chosen persona file exactly as stored, unknown fields included. With no file chosen it is a new, empty " +
          "dataset named after the colleague and the operator; a JSONL or list file comes back converted, with " +
          "convertedFrom naming it, and is saved as a new persona file.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("train.dataset.save", "/api/train/dataset/:agentID/document", {
      params: { agentID: Schema.String },
      payload: Schema.Struct({ document: Schema.Unknown }),
      success: Schema.Struct({
        ok: Schema.Boolean,
        file: Schema.optional(Schema.String),
        examples: Schema.optional(Schema.Finite),
        problem: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
      }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.dataset.save",
        summary: "Save a colleague's edited dataset",
        description:
          "Writes the dataset to the chosen persona file, or to a new persona file in NovaClaw's data folder that " +
          "becomes the chosen one. It is saved even when it cannot train yet; problem then says why, after its " +
          "variables are expanded the way training expands them.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.dataset.example", "/api/train/dataset/:agentID/example", {
      params: { agentID: Schema.String },
      success: Schema.Struct({ ok: Schema.Boolean, file: Schema.optional(Schema.String), error: Schema.optional(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.dataset.example",
        summary: "Save an example dataset to edit",
        description:
          "Writes a starter persona file with one conversation, so the operator has something to edit. Never " +
          "overwrites an example that already exists.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("train.persona.import", "/api/train/persona/:agentID", {
      params: { agentID: Schema.String },
      payload: Schema.Struct({ persona: Schema.Unknown, file: Schema.optional(Schema.String) }),
      success: Schema.Struct({
        ok: Schema.Boolean,
        conversations: Schema.optional(Schema.Finite),
        memories: Schema.optional(Schema.Finite),
        error: Schema.optional(Schema.String),
      }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.persona.import",
        summary: "Import a persona into a colleague",
        description:
          "Replaces this colleague's conversations and memory sets with the ones in a persona file (the old ones are " +
          "kept as history); its identity and styles are merged into the plan. The next run trains on them from " +
          "the pipeline's base model. A file holding only a training set is taken as the conversations. file is the name of the file it came from; the plan keeps it and the time of import, so the owner can see that the imported conversations, not the written ones, are what the next run trains.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("train.run.get", "/api/train/run/:runID", {
      params: { runID: Schema.String },
      success: Schema.Struct({ run: Schema.optional(TrainRunDetail) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.run.get",
        summary: "One training run with its log",
        description: "The run, including the tail of its log. Absent when no such run exists.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "train",
      description: "Sleep training: colleagues learn their personality, then each night their diary, on a GPU box.",
    }),
  )
