import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"

const GenomeWarning = Schema.Struct({
  level: Schema.Literals(["info", "weak", "strong"]),
  text: Schema.String,
  places: Schema.optional(Schema.Array(Schema.String)),
})

export const TrainKind = Schema.Literals(["priming", "nightly", "continue", "restore", "bake", "test", "import"])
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

export const TrainPlan = Schema.Struct({
  agent: Schema.String,
  model: Schema.String,
  sleepAt: Schema.optional(Schema.String),
  enabled: Schema.Boolean,
  adapter: Schema.optional(Schema.String),
  servedModel: Schema.optional(Schema.String),
  lastSleepDay: Schema.optional(Schema.String),
  genomeFile: Schema.optional(Schema.String),
  hold: Schema.optional(Schema.Boolean),
  candidate: Schema.optional(Schema.String),
  selfAccess: Schema.optional(Schema.Boolean),
  baked: Schema.optional(Schema.String),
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

export const TrainGenomeCheck = Schema.Union([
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
    warnings: Schema.Array(GenomeWarning),
  }),
  Schema.Struct({ error: Schema.String }),
])

export const TrainGenomeOpened = Schema.Struct({
  ok: Schema.Boolean,
  file: Schema.optional(Schema.String),
  convertedFrom: Schema.optional(Schema.String),
  document: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.String),
})

export const TrainGenomeSaved = Schema.Struct({
  ok: Schema.Boolean,
  file: Schema.optional(Schema.String),
  examples: Schema.optional(Schema.Finite),
  problem: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
})

export const TrainPlanView = Schema.Struct({
  ...TrainPlan.fields,
  agentName: Schema.String,
  genomeCheck: Schema.optional(TrainGenomeCheck),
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
  epoch: Schema.optional(Schema.String),
  examples: Schema.optional(Schema.Finite),
  adapter: Schema.optional(Schema.String),
  adapterRemoved: Schema.optional(Schema.Boolean),
  testTarget: Schema.optional(Schema.String),
  benchmark: Schema.optional(Schema.String),
  score: Schema.optional(Schema.Finite),
  scoreOf: Schema.optional(Schema.Finite),
  previousAdapter: Schema.optional(Schema.String),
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
    Schema.Struct({ name: Schema.String, run: Schema.String, trained: Schema.Finite }),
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
          "epoch.jsonl (the exact epoch its run sent to the GPU box, when it is still on this computer) and adapter.tar " +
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
          "under a new name, keeps its epoch as that adapter's epoch, and serves it for this colleague. The adapter it " +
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
          "(like 03:00; null clears it), whether the plan is on, epochs, the share of answers without thinking, " +
          "and the opt-in levers (erase identity, test after, unlearn). " +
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
        adapter: Schema.optional(Schema.String),
        epochs: Schema.optional(Schema.Finite),
      }),
      success: Schema.Struct({ run: Schema.optional(TrainRunSummary), refused: Schema.optional(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.run.start",
        summary: "Train a colleague now",
        description:
          "Starts a priming run (the first adapter) or a nightly run (the next one) for a colleague " +
          "with a plan, or a continue run: adapter names an earlier run's adapter, which trains `epochs` more " +
          "epochs on the epoch linked from the chosen genome. epochs (1 to 50) overrides the plan's for this run. Only one run happens " +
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
    HttpApiEndpoint.put("train.genome.choose", "/api/train/genome/:agentID", {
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
        identifier: "v2.train.genome.choose",
        summary: "Choose the genome a colleague trains from",
        description:
          "Names a genome file on the machine running NovaClaw. Every training run links it into an epoch, the flat set " +
          "of conversations sent to the GPU box. If the file disappears, training refuses until another is chosen. " +
          "A colleague with no training plan gets one here, on its own model when that is trainable, else the first trainable model.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("train.genome.document", "/api/train/genome/:agentID/document", {
      params: { agentID: Schema.String },
      success: TrainGenomeOpened,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.genome.document",
        summary: "Open a colleague's genome for editing",
        description:
          "The chosen genome as stored. With none chosen it is a new genome with an identity and a skills section, whose " +
          "YOU and MATE variables hold the colleague's and the operator's names. A persona, JSONL or list file " +
          "comes back converted, with convertedFrom naming it, and is saved as a new genome file.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.genome.open", "/api/train/genome/:agentID/open", {
      params: { agentID: Schema.String },
      payload: Schema.Struct({ file: Schema.String }),
      success: TrainGenomeOpened,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.genome.open",
        summary: "Read another genome file",
        description:
          "Opens any genome, persona, JSONL or list file on this machine without choosing it, so the editor can copy " +
          "sections out of it or pick it as the partner of a recombination.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("train.genome.description", "/api/train/genome/:agentID/description", {
      params: { agentID: Schema.String },
      success: Schema.Struct({
        ok: Schema.Boolean,
        file: Schema.optional(Schema.String),
        description: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
      }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.genome.description",
        summary: "Read the chosen genome's description, as training will see it",
        description:
          "The description of the colleague's chosen genome with its variables expanded the way linking expands them. " +
          "Train shows it before a run starts, so the operator reads exactly what they agree to. Absent when the genome " +
          "has none; error when it cannot be linked.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("train.genome.save", "/api/train/genome/:agentID/document", {
      params: { agentID: Schema.String },
      payload: Schema.Struct({ document: Schema.Unknown }),
      success: TrainGenomeSaved,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.genome.save",
        summary: "Save a colleague's edited genome",
        description:
          "Writes the genome into the chosen genome folder: _genome.json for the header every gene shares and one " +
          "<id>.json per gene, rewriting only the files that changed and removing genes no longer in it. With no " +
          "folder chosen yet, or a zip or single file chosen, it becomes a new folder in NovaClaw's data folder that " +
          "becomes the chosen one. It is saved even when it cannot train yet; problem then says why, as linking finds it.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("train.genome.parts", "/api/train/genome/:agentID/parts", {
      params: { agentID: Schema.String },
      payload: Schema.Struct({
        header: Schema.optional(Schema.Unknown),
        genes: Schema.optional(Schema.Array(Schema.Unknown)),
        removed: Schema.optional(Schema.Array(Schema.String)),
      }),
      success: TrainGenomeSaved,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.genome.parts",
        summary: "Save only the changed genes or header of a colleague's genome folder",
        description:
          "header replaces _genome.json; each of genes, a section with its id, is written to <id>.json; each id in " +
          "removed deletes that gene. The rest of the folder is left untouched. Refused until the chosen genome is a folder.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("train.genome.zip", "/api/train/genome/:agentID/zip", {
      params: { agentID: Schema.String },
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.genome.zip",
        summary: "Save a colleague's genome as a zip",
        description: "The chosen genome as a .genome.zip holding _genome.json and one <id>.json per gene, to keep or to open on another NovaClaw.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.genome.example", "/api/train/genome/:agentID/example", {
      params: { agentID: Schema.String },
      success: Schema.Struct({ ok: Schema.Boolean, file: Schema.optional(Schema.String), error: Schema.optional(Schema.String) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.genome.example",
        summary: "Save an example genome to edit",
        description:
          "Writes a starter genome with an identity section and a tool-calling skills section, so the operator has " +
          "something to edit. Never overwrites an example that already exists.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("train.genome.import", "/api/train/genome/:agentID/import", {
      params: { agentID: Schema.String },
      payload: Schema.Struct({ source: Schema.optional(Schema.String), zip: Schema.optional(Schema.String), file: Schema.optional(Schema.String) }),
      success: TrainGenomeSaved,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.genome.import",
        summary: "Import a genome into a colleague",
        description:
          "Takes the text of a genome, persona, JSONL or list file as source, or a genome zip as base64 in zip, saves " +
          "it as a new genome folder in NovaClaw's data folder and chooses it. file is the name it came from, quoted in any error.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.genome.epoch", "/api/train/genome/:agentID/epoch", {
      params: { agentID: Schema.String },
      payload: Schema.Struct({
        document: Schema.optional(Schema.Unknown),
        seed: Schema.optional(Schema.Finite),
        date: Schema.optional(Schema.String),
        splice: Schema.optional(Schema.Finite),
        noThink: Schema.optional(Schema.Finite),
      }),
      success: Schema.Struct({
        ok: Schema.Boolean,
        examples: Schema.optional(Schema.Finite),
        spliced: Schema.optional(Schema.Finite),
        duplicates: Schema.optional(Schema.Finite),
        withoutThinking: Schema.optional(Schema.Finite),
        byModel: Schema.optional(Schema.Finite),
        germline: Schema.optional(Schema.Finite),
        sections: Schema.optional(
          Schema.Array(
            Schema.Struct({
              id: Schema.String,
              title: Schema.String,
              kind: Schema.String,
              on: Schema.Boolean,
              conversations: Schema.Finite,
              linked: Schema.Finite,
            }),
          ),
        ),
        warnings: Schema.optional(Schema.Array(GenomeWarning)),
        jsonl: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
      }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.genome.epoch",
        summary: "Preview the epoch a genome links into",
        description:
          "Links the given genome, or the chosen one, exactly as a training run would: variables expanded for date " +
          "(YYYY-MM-DD, today when absent), sections that are off left out, weights applied, identity exchanges " +
          "spliced into tasks at the splice share, copies without thinking added, all shuffled by seed. Returns the " +
          "counts per section, warnings, and the epoch itself as JSONL, which is what the trainer receives.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("train.genome.recombine", "/api/train/genome/:agentID/recombine", {
      params: { agentID: Schema.String },
      payload: Schema.Struct({ partner: Schema.String, name: Schema.String, seed: Schema.optional(Schema.Finite) }),
      success: Schema.Struct({
        ok: Schema.Boolean,
        file: Schema.optional(Schema.String),
        name: Schema.optional(Schema.String),
        generation: Schema.optional(Schema.Finite),
        conversations: Schema.optional(Schema.Finite),
        error: Schema.optional(Schema.String),
      }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.train.genome.recombine",
        summary: "Make a child genome from this colleague's genome and a partner",
        description:
          "Recombines the chosen genome with the partner genome file into a new genome for a child called name. " +
          "Germline sections keep every conversation of both parents; a skill comes whole from one parent; other " +
          "sections take each conversation from either parent; lineage records both parents. The child is only " +
          "written to a new file: nothing trains on it, and no colleague uses it, until the operator chooses it.",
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
      description: "Sleep training: each night a colleague trains on the epoch its genome links into, on a GPU box.",
    }),
  )
