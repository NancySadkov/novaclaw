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
  Schema.Struct({ type: Schema.Literal("new-day") }),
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
  Schema.Struct({ type: Schema.Literal("announced-tool") }).annotate({
    description: "Fires when a turn promised a tool call and never made one.",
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
      "`count` (default 20) `.md` files outside ./tmp. `<COUNT>` in the text is replaced with the " +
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
      "Retired. Accepted only so config rows stored before 2026-10-19 still load; never fires. The exit " +
      "review's verdict is now always delivered by the harness.",
  }),
]).annotate({ description: "A harness-owned event selector. Script hooks fire when their command exits successfully." })
export type Hook = typeof Hook.Type

export class Info extends Schema.Class<Info>("ConfigV2.Nudge")({
  id: Schema.String,
  name: Schema.String,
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
