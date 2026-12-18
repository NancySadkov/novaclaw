export * as ConfigNudge from "./nudge"

import { Schema } from "effect"

export const Hook = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text-match"), pattern: Schema.String }),
  Schema.Struct({ type: Schema.Literal("write-match"), pattern: Schema.String }).annotate({
    description:
      "Fires when the content a writing tool is about to write matches the pattern. Never tested against a tool's OUTPUT, so text the agent merely read cannot fire it.",
  }),
  Schema.Struct({
    type: Schema.Literal("tool-call"),
    tool: Schema.String,
    phase: Schema.Literals(["before", "after"]).pipe(Schema.optional),
  }),
  Schema.Struct({
    type: Schema.Literal("shell-command"),
    pattern: Schema.String,
    phase: Schema.Literals(["before", "after"]).pipe(Schema.optional),
  }),
  Schema.Struct({ type: Schema.Literal("mcp-call"), server: Schema.String }),
  Schema.Struct({ type: Schema.Literal("file-read"), extension: Schema.String }),
  Schema.Struct({ type: Schema.Literal("file-write"), extension: Schema.String }),
  Schema.Struct({ type: Schema.Literal("javascript"), code: Schema.String }).annotate({
    description:
      "Evaluate a JavaScript expression against a successful text-file edit. The file variable has absolute path and sizeBytes fields.",
  }),
  Schema.Struct({ type: Schema.Literal("after-compaction") }),
  Schema.Struct({ type: Schema.Literal("resource-pressure"), level: Schema.Literals(["warning", "floor", "either"]) }),
  Schema.Struct({ type: Schema.Literal("time-of-day"), after: Schema.String, before: Schema.String }),
  Schema.Struct({ type: Schema.Literal("new-day") }).annotate({
    description: "Retired: a new day is a feeling in the colleague's Feelings settings. Accepted only so config rows stored before 2026-12-15 still load; never fires.",
  }),
  Schema.Struct({ type: Schema.Literal("interval"), minutes: Schema.Number }),
  Schema.Struct({ type: Schema.Literal("script"), command: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("repeated-tool"),
    tool: Schema.String.pipe(Schema.optional),
    count: Schema.Number.pipe(Schema.optional),
    kind: Schema.Literals(["identical", "failure"]).pipe(Schema.optional),
  }).annotate({
    description:
      "Fires when the agent calls the same tool with the same arguments (or to the same failing target) N times in a row. The harness detects the loop; this hook only selects which loops a nudge answers.",
  }),
  Schema.Struct({ type: Schema.Literal("stuck") }).annotate({
    description:
      "Fires when the runner's no-progress appraisal says the session is repeating itself without changing the result.",
  }),
  Schema.Struct({ type: Schema.Literal("session-restarted") }).annotate({
    description: "Fires once when a provider recovery restarts the session. Replaces the hardcoded restart notice.",
  }),
  Schema.Struct({ type: Schema.Literal("empty-turn"), count: Schema.Number.pipe(Schema.optional) }).annotate({
    description:
      "Fires when a turn ends with no reply and no tool call. count 1 is the first recovery, 2 the diagnostic.",
  }),
  Schema.Struct({ type: Schema.Literal("announced-tool"), phrases: Schema.Array(Schema.String).pipe(Schema.optional) }).annotate({
    description:
      "Fires when a turn ended with a reply but no tool call, and the reply's last sentence matches one of `phrases`: " +
      "case-insensitive regular expressions, one per language or wording, tested against the end of the reply " +
      "(\"I'll read the file.\", \"让我查看一下文件\", \"Je vais lire le fichier.\"). Without phrases the shipped list is used.",
  }),
  Schema.Struct({ type: Schema.Literal("model-substituted") }).annotate({
    description:
      "Fires when a turn ran on a substitute because the colleague's assigned model is switched off or unreachable. " +
      "#<SUBSTITUTION> in the text is replaced with which model ran, which was assigned, and why.",
  }),
  Schema.Struct({ type: Schema.Literal("model-fit") }).annotate({
    description:
      "Fires when the colleague's model is below what its role needs. #<MODEL_FIT> in the text is replaced with the model and the gap.",
  }),
  Schema.Struct({ type: Schema.Literal("quality-unprovisioned") }).annotate({
    description: "Fires once per session when quality checks are on but no check command is configured.",
  }),
  Schema.Struct({ type: Schema.Literal("goal-drive") }).annotate({
    description:
      "Fires before each round of an unattended colleague's own work, every round. #<GOAL_DRIVE> in the text is replaced with the " +
      "harness's prompt for that round: work the durable goal, take the next plan step, or re-check after a rest. " +
      "Switched off, the colleague does not start a round on its own: it waits for a message, a feeling or a timer.",
  }),
  Schema.Struct({ type: Schema.Literal("carry-on") }).annotate({
    description: "Retired: the message lives in the colleague's Work settings (Wait for input). Accepted only so config rows stored before 2026-11-30 still load; never fires.",
  }),
  Schema.Struct({ type: Schema.Literal("textual-call") }).annotate({
    description:
      "Fires when a reply wrote a tool call out as text instead of calling the tool. #<TEXTUAL_CALL> in the text is replaced with what was written and how to call it properly.",
  }),
  Schema.Struct({
    type: Schema.Literal("step-tokens"),
    channel: Schema.Literals(["reasoning", "answer", "tool"]),
    tokens: Schema.Number,
  }).annotate({
    description:
      "Fires when ONE model step generated at least this many tokens on one channel — `reasoning` " +
      "deliberation, `answer` reply text, or `tool` tool-call arguments. The answer channel is a " +
      "step-ending budget, and the reasoning channel breaks a repetition loop, without truncating a " +
      "reply mid-sentence the way a `max_tokens` cap would.",
  }),
  Schema.Struct({
    type: Schema.Literal("markdown-budget"),
    count: Schema.Number.pipe(Schema.optional),
  }).annotate({
    description:
      "Refuses a NEW `.md` file written into the project while the project already holds more than " +
      "`count` (default 20) `.md` files outside ./tmp. `#<COUNT>` in the text is replaced with the " +
      "current total at refusal time.",
  }),
  Schema.Struct({ type: Schema.Literal("ask"), question: Schema.String }).annotate({
    description:
      "Ask a model a single yes/no question with the conversation's current context as prefix. The nudge fires when the answer contains yes.",
  }),
  Schema.Struct({ type: Schema.Literal("prompt"), request: Schema.String }).annotate({
    description:
      "Ask a model to write this nudge's body for the conversation's current context, quoting it in a fenced block. The fenced body becomes the delivered text.",
  }),
  Schema.Struct({ type: Schema.Literal("working-folder") }).annotate({
    description:
      "Fires at the start of a turn when the colleague's working folder is new to the session or has changed, " +
      "and again after each compaction. `<WORKING_FOLDER>` in the text is replaced with the folder, its project " +
      "root, whether it uses Git, and a short listing of its files.",
  }),
  Schema.Struct({ type: Schema.Literal("scratch-cleanup") }).annotate({
    description:
      "Fires once per scratch cleanup cycle, on the officer's next turn after its scratch folder's trash list " +
      "was written (files that will be deleted at the next review unless changed).",
  }),
  Schema.Struct({ type: Schema.Literal("introspection") }).annotate({
    description: "Retired. Accepted only so config rows stored before 2026-10-15 still load; never fires.",
  }),
  Schema.Struct({ type: Schema.Literal("finish-audit") }).annotate({
    description:
      "Fires, every time, when the review of a colleague's exit says the work is not done (or could not tell). " +
      "#<FINISH_AUDIT> in the text is replaced with the verdict. Switched off, the colleague is not told and does not go on by itself.",
  }),
  Schema.Struct({ type: Schema.Literal("cut-reply") }).annotate({
    description:
      "Fires, every time, when a reply was cut off, by the output limit or by a touch, a feeling or a message arriving while it was written, so the colleague finishes it from where it stops instead of starting over. " +
      "#<CUT_REPLY> in the text is replaced with the harness's instruction. Switched off, a cut reply stays cut.",
  }),
  Schema.Struct({ type: Schema.Literal("unfinished-shell") }).annotate({
    description:
      "Fires, every time, when a colleague asks to exit while commands it started are still running. " +
      "#<UNFINISHED_SHELLS> in the text is replaced with the running commands. Switched off, the exit is reviewed as usual.",
  }),
  Schema.Struct({ type: Schema.Literal("quality-failed") }).annotate({
    description:
      "Fires, every time, when one of the colleague's quality checks fails. #<QUALITY_FAILURE> in the text is " +
      "replaced with the check, its command and its output. Switched off, the failure is recorded but the colleague is not told.",
  }),
]).annotate({ description: "A harness-owned event selector. Script hooks fire when their command exits successfully." })
export type Hook = typeof Hook.Type

export const CATEGORIES = ["drive", "recovery", "guard", "notice", "team", "custom"] as const
export const Category = Schema.Literals(CATEGORIES)
export type Category = typeof Category.Type

export class Info extends Schema.Class<Info>("ConfigV2.Nudge")({
  id: Schema.String,
  name: Schema.String,
  category: Category.pipe(Schema.optional).annotate({
    description:
      "Which kind of nudge this is, for sorting them in the editor: drive (keeps a colleague working), recovery " +
      "(gets it unstuck), guard (keeps its work tidy), notice (tells it about its situation), team (its management " +
      "duties) or custom. Absent means custom.",
  }),
  enabled: Schema.Boolean.pipe(Schema.optional),
  hook: Hook,
  text: Schema.String,
  script: Schema.String.pipe(Schema.optional).annotate({
    description: "Optional command whose bounded stdout is appended to the instruction at delivery time.",
  }),
  spammable: Schema.Boolean.pipe(Schema.optional).annotate({
    description:
      "Repeat as often as the trigger fires. Off by default: a nudge is delivered at most once per 30 minutes and at most once per context epoch.",
  }),
  wake: Schema.Boolean.pipe(Schema.optional).annotate({
    description:
      "Allow a delivery from this nudge to start a turn on an idle session. Off by default: background prompts are read at the officer's next turn rather than opening one.",
  }),
  minSubordinates: Schema.Number.pipe(Schema.optional).annotate({
    description: "Deliver only when the officer has at least this many direct subordinates.",
  }),
  requireNoSubordinates: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Deliver only when the officer has no direct subordinates.",
  }),
  tokenRate: Schema.Struct({ tokens: Schema.Number, windowSeconds: Schema.Number }).pipe(Schema.optional).annotate({
    description: "Deliver only when the agent generated at least this many tokens in the last windowSeconds.",
  }),
  requireTmpFolder: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Deliver only when the project folder contains a ./tmp directory.",
  }),
  clearChat: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Clear the officer's chat before inserting the nudge.",
  }),
  forceCompaction: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Force a context compaction before inserting the nudge.",
  }),
  compactingBreak: Schema.Boolean.pipe(Schema.optional).annotate({
    description:
      "Compacting Break: fold the whole context before inserting the nudge, keeping no recent steps, so a loop the agent would re-read is gone.",
  }),
  stopOfficer: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Stop the officer (interrupt its current work).",
  }),
  sleepSeconds: Schema.Number.pipe(Schema.optional).annotate({
    description: "Put the officer to sleep for this many seconds before inserting the nudge.",
  }),
  cooldownSeconds: Schema.Number.pipe(Schema.optional).annotate({
    description: "Seconds this nudge stays silent after firing, independent of the quiet rule.",
  }),
  stuckDetected: Schema.Boolean.pipe(Schema.optional).annotate({
    description:
      "Count toward the officer's hourly stuck counter when this nudge matches; the counter reaching the threshold forces a Compacting Break.",
  }),
  default: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "True for shipped default nudges. The UI badges these and can hide them.",
  }),
}) {}

export const List = Schema.Array(Info)
