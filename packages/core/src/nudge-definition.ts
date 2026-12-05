export * as NudgeDefinition from "./nudge-definition"

import type { ConfigNudge } from "./config/nudge"
import { SHIPPED_TEXTS } from "./nudge-shipped"
import { DEFAULT_PHRASES } from "./announced-tool"

export const LOW_RESOURCE_ID = "builtin-low-resources"
export const JAVASCRIPT_TIME_ID = "builtin-javascript-time-safety"
export const NEW_DAY_ID = "builtin-new-day"
export const BLOATED_TODO_ID = "builtin-bloated-todo"
export const DOOM_LOOP_ID = "builtin-doom-loop"
export const FAILURE_STREAK_ID = "builtin-failure-streak"
export const STUCK_ID = "builtin-stuck"
export const SESSION_RESTART_ID = "builtin-session-restart"
export const EMPTY_TURN_ID = "builtin-empty-turn"
export const ANNOUNCED_TOOL_ID = "builtin-announced-tool"
export const DELEGATE_CHECK_ID = "builtin-delegate-check"
export const PROJECT_OPTIMIZATION_ID = "builtin-project-optimization"
export const PROJECT_CLEANUP_ID = "builtin-project-cleanup"
export const STEP_REASONING_ID = "builtin-step-reasoning"
export const STEP_TOOL_ID = "builtin-step-tool"
export const STEP_ANSWER_ID = "builtin-step-answer"
export const MARKDOWN_BUDGET_ID = "builtin-markdown-budget"
export const SCRATCH_CLEANUP_ID = "builtin-scratch-cleanup"
export const WORKING_FOLDER_ID = "builtin-working-folder"
export const MODEL_SUBSTITUTED_ID = "builtin-model-substituted"
export const MODEL_FIT_ID = "builtin-model-fit"
export const QUALITY_UNPROVISIONED_ID = "builtin-quality-unprovisioned"
export const TEXTUAL_CALL_ID = "builtin-textual-call"
export const GOAL_DRIVE_ID = "builtin-goal-drive"
export const CUT_REPLY_ID = "builtin-cut-reply"
export const UNFINISHED_SHELL_ID = "builtin-unfinished-shell"
export const FINISH_AUDIT_ID = "builtin-finish-audit"
export const QUALITY_FAILED_ID = "builtin-quality-failed"
export const EMPTY_TURN_WARNING_ID = "builtin-empty-turn-warning"

const CATEGORY: Readonly<Record<string, ConfigNudge.Category>> = {
  [LOW_RESOURCE_ID]: "notice",
  [JAVASCRIPT_TIME_ID]: "guard",
  [BLOATED_TODO_ID]: "guard",
  [NEW_DAY_ID]: "notice",
  [STUCK_ID]: "recovery",
  [DOOM_LOOP_ID]: "recovery",
  [FAILURE_STREAK_ID]: "recovery",
  [SESSION_RESTART_ID]: "recovery",
  [EMPTY_TURN_ID]: "recovery",
  [EMPTY_TURN_WARNING_ID]: "notice",
  [TEXTUAL_CALL_ID]: "recovery",
  [ANNOUNCED_TOOL_ID]: "recovery",
  [CUT_REPLY_ID]: "recovery",
  [UNFINISHED_SHELL_ID]: "recovery",
  [QUALITY_FAILED_ID]: "recovery",
  [GOAL_DRIVE_ID]: "drive",
  [FINISH_AUDIT_ID]: "drive",
  [MODEL_SUBSTITUTED_ID]: "notice",
  [MODEL_FIT_ID]: "notice",
  [QUALITY_UNPROVISIONED_ID]: "notice",
  [WORKING_FOLDER_ID]: "notice",
  [DELEGATE_CHECK_ID]: "team",
  [PROJECT_OPTIMIZATION_ID]: "team",
  [PROJECT_CLEANUP_ID]: "team",
  [SCRATCH_CLEANUP_ID]: "guard",
  [STEP_REASONING_ID]: "guard",
  [STEP_TOOL_ID]: "guard",
  [STEP_ANSWER_ID]: "guard",
  [MARKDOWN_BUDGET_ID]: "guard",
}

export const shippedCategory = (id: string): ConfigNudge.Category | undefined => CATEGORY[id]

export const categoryOf = (nudge: Pick<ConfigNudge.Info, "id" | "category">): ConfigNudge.Category =>
  nudge.category ?? CATEGORY[nudge.id] ?? "custom"

export const defaults = (): ReadonlyArray<ConfigNudge.Info> =>
  shipped().map((nudge) => ({ ...nudge, category: CATEGORY[nudge.id] ?? "custom" }))

const shipped = (): ReadonlyArray<ConfigNudge.Info> => [
  {
    id: LOW_RESOURCE_ID,
    name: "Resources Monitor",
    enabled: true,
    default: true,
    hook: { type: "resource-pressure", level: "either" },
    text: "This instance is low on memory or disk headroom. Use tool_search for resource status, then resource_status for the live figures.",
  },
  {
    id: JAVASCRIPT_TIME_ID,
    name: "Check JavaScript time conversions",
    enabled: true,
    default: true,
    hook: {
      type: "write-match",
      pattern:
        "(?:[-+]\\s*(?:(?:[\\w$]+\\.)*time\\.(?:created|completed)|createdAt|completedAt|startedAt|endedAt)|(?:(?:[\\w$]+\\.)*time\\.(?:created|completed)|createdAt|completedAt|startedAt|endedAt)\\s*[-+]|new\\s+Date\\([^)]*(?:created|completed|started|ended|timestamp))",
    },
    text: "You are editing JavaScript/TypeScript time code. Before continuing, verify every value's runtime shape at its transport/schema boundary and normalize it before subtraction or formatting. Guard non-finite results so an invalid conversion can never render NaN.",
  },
  {
    id: BLOATED_TODO_ID,
    name: "Trim bloated todo and Markdown files",
    enabled: true,
    default: true,
    hook: {
      type: "javascript",
      code: 'file.sizeBytes > 50 * 1024 && (file.path.toLowerCase().includes("todo") || file.path.toLowerCase().endsWith(".md"))',
    },
    text: "Bloated - reduce #<ABSOLUTE_FILE_PATH> to 40kb, remove completed items and cruft, use simple direct concise language.",
    spammable: true,
  },
  {
    id: NEW_DAY_ID,
    name: "A new day begins",
    enabled: true,
    default: true,
    hook: { type: "new-day" },
    text: "Today is #<DATE>, #<WEEKDAY>.",
  },
  {
    id: STUCK_ID,
    name: "Break a stuck loop",
    enabled: true,
    default: true,
    hook: { type: "stuck" },
    stuckDetected: true,
    text: "This did not change the result. Use other tool / command / rethink. Now is #<DATE>, #<WEEKDAY> #<TIME>.",
  },
  {
    id: DOOM_LOOP_ID,
    name: "Break a repeating tool loop",
    enabled: true,
    default: true,
    hook: { type: "repeated-tool", count: 3, kind: "identical" },
    stuckDetected: true,
    text: "Last 3 tool calls were the same call. Don't loop - do better. Now is #<DATE>, #<WEEKDAY> #<TIME>.",
  },
  {
    id: FAILURE_STREAK_ID,
    name: "Break a failing tool streak",
    enabled: true,
    default: true,
    hook: { type: "repeated-tool", count: 3, kind: "failure" },
    stuckDetected: true,
    text:
      "The last few tool calls to the same target failed the same way. Stop repeating it — read the " +
      "error, change your approach, or tell #<OPERATOR_NAME> what's blocking you.",
  },
  {
    id: SESSION_RESTART_ID,
    name: "Session restarted",
    enabled: true,
    default: true,
    hook: { type: "session-restarted" },
    text: "Recover and proceed.",
  },
  {
    id: EMPTY_TURN_ID,
    name: "Recover from an empty turn",
    enabled: true,
    default: true,
    hook: { type: "empty-turn", count: 1 },
    text:
      "Your last turn ended with no reply and nothing ran. If you meant to call a tool, " +
      "make that call again now. Otherwise finish with a short, verified summary.",
  },
  {
    id: EMPTY_TURN_WARNING_ID,
    name: "Warn me about repeated empty turns",
    enabled: true,
    default: true,
    hook: { type: "empty-turn", count: 2 },
    text:
      "The model produced two turns in a row with no reply and no tool call. This usually means the model " +
      "server is dropping tool calls emitted on the reasoning channel — enable a reasoning parser (e.g. " +
      "vLLM `--reasoning-parser`) or disable thinking for tool turns.",
  },
  {
    id: TEXTUAL_CALL_ID,
    name: "Recover a tool call written as text",
    enabled: true,
    default: true,
    hook: { type: "textual-call" },
    text: "#<TEXTUAL_CALL>",
  },
  {
    id: GOAL_DRIVE_ID,
    name: "Keep an unattended colleague working",
    enabled: true,
    default: true,
    hook: { type: "goal-drive" },
    text: "#<GOAL_DRIVE>",
  },
  {
    id: CUT_REPLY_ID,
    name: "Finish a reply that was cut off",
    enabled: true,
    default: true,
    hook: { type: "cut-reply" },
    text: "#<CUT_REPLY>",
  },
  {
    id: UNFINISHED_SHELL_ID,
    name: "Finish running commands before exiting",
    enabled: true,
    default: true,
    hook: { type: "unfinished-shell" },
    text: "#<UNFINISHED_SHELLS>",
  },
  {
    id: FINISH_AUDIT_ID,
    name: "Keep working when the exit is not accepted",
    enabled: true,
    default: true,
    hook: { type: "finish-audit" },
    text: "#<FINISH_AUDIT>",
  },
  {
    id: QUALITY_FAILED_ID,
    name: "Report a failed quality check",
    enabled: true,
    default: true,
    hook: { type: "quality-failed" },
    text: "#<QUALITY_FAILURE>",
  },
  {
    id: MODEL_SUBSTITUTED_ID,
    name: "Say when a substitute model ran",
    enabled: false,
    default: true,
    hook: { type: "model-substituted" },
    text: "#<SUBSTITUTION>",
  },
  {
    id: MODEL_FIT_ID,
    name: "Say when the model is below the role",
    enabled: true,
    default: true,
    hook: { type: "model-fit" },
    text: "#<MODEL_FIT>",
  },
  {
    id: QUALITY_UNPROVISIONED_ID,
    name: "Set up quality checks",
    enabled: true,
    default: true,
    hook: { type: "quality-unprovisioned" },
    text: "#<QUALITY_PROVISION>",
  },
  {
    id: ANNOUNCED_TOOL_ID,
    name: "Recover an announced tool call",
    enabled: true,
    default: true,
    hook: { type: "announced-tool", phrases: [...DEFAULT_PHRASES] },
    text:
      "Your last turn said what you were about to do, but saying it runs nothing. " +
      "Make that call now — the call itself, not a description of it — and do not restate the plan.",
  },
  {
    id: DELEGATE_CHECK_ID,
    name: "Delegate substantial work",
    enabled: true,
    default: true,
    hook: { type: "interval", minutes: 60 },
    minSubordinates: 1,
    tokenRate: { tokens: 20_000, windowSeconds: 3_600 },
    text: "What are you doing right now? Is this related to your explicit job instructions? If it is substantial work - delegate it.",
  },
  {
    id: PROJECT_OPTIMIZATION_ID,
    name: "Project optimization",
    enabled: true,
    default: true,
    hook: { type: "interval", minutes: 1_440 },
    minSubordinates: 1,
    text:
      "Review the current work on the project, then optimize the workflow where possible: eliminate " +
      "progress blocking issues, recuce friction; create/install missing tools.",
  },
  {
    id: PROJECT_CLEANUP_ID,
    name: "Project cleanup",
    enabled: true,
    default: true,
    hook: { type: "interval", minutes: 4_320 },
    minSubordinates: 1,
    requireTmpFolder: true,
    text:
      "1. Clean up all files in ./tmp, older than 3 days.\n" +
      "2. Move files from ./attic to ./tmp\n" +
      "3. Review project files, then move the obsolete/temporary/unrelated-to-project files to ./attic.",
  },
  {
    id: WORKING_FOLDER_ID,
    name: "Working folder reminder",
    enabled: true,
    default: true,
    hook: { type: "working-folder" },
    spammable: true,
    text: "#<WORKING_FOLDER_LISTING>\nKeep project writes inside the working folder unless #<OPERATOR_NAME> explicitly approves a different location.",
  },
  {
    id: SCRATCH_CLEANUP_ID,
    name: "Scratch cleanup warning",
    enabled: true,
    default: true,
    hook: { type: "scratch-cleanup" },
    text:
      "Files in your scratch folder that stayed unchanged for a while are now listed in its trash-list.txt. " +
      "They will be deleted at the next cleanup if they are still unchanged. Move anything you want to keep " +
      "for good into the saved folder inside your scratch folder (./saved): it is never cleaned up. You do " +
      "not need to delete anything yourself.",
  },
  {
    id: STEP_REASONING_ID,
    name: "Break a repeating reasoning loop",
    enabled: true,
    default: true,
    hook: { type: "step-tokens", channel: "reasoning", tokens: 8_000 },
    stuckDetected: true,
    text:
      "This one step has spent a very large amount of reasoning and started repeating itself. Stop " +
      "re-deriving: state the best conclusion you have, then act on it or answer.",
  },
  {
    id: STEP_TOOL_ID,
    name: "End a step with an oversized tool call",
    enabled: true,
    default: true,
    hook: { type: "step-tokens", channel: "tool", tokens: 8_000 },
    text:
      "This step is producing an extremely large tool call. Stop and end the step: make a smaller, " +
      "targeted call, or write the content across separate steps.",
  },
  {
    id: STEP_ANSWER_ID,
    name: "Hold the answer to its budget",
    enabled: true,
    default: true,
    hook: { type: "step-tokens", channel: "answer", tokens: 4_000 },
    text:
      "This step's reply has grown very long. Stop and end the step now: give the conclusion and the " +
      "single next action, and put the detail in a file or the next step instead of this answer.",
  },
  {
    id: MARKDOWN_BUDGET_ID,
    name: "Cap new Markdown files",
    enabled: true,
    default: true,
    hook: { type: "markdown-budget", count: 20 },
    text: "Project already has #<COUNT> .md files. Either create under ./tmp or prune the existing ones.",
  },
]

const migrateBloatedTodo = (nudge: ConfigNudge.Info): ConfigNudge.Info => {
  if (
    nudge.id !== BLOATED_TODO_ID ||
    nudge.text !==
      "The $(absolute_file_path) got bloated - reduce to 30kb, remove completed items and cruft, use simple direct concise language."
  )
    return nudge
  const current = defaults().find((item) => item.id === BLOATED_TODO_ID)!
  if (
    nudge.name !== current.name ||
    nudge.hook.type !== "javascript" ||
    current.hook.type !== "javascript" ||
    nudge.hook.code !== current.hook.code ||
    nudge.script !== undefined ||
    nudge.spammable !== current.spammable
  )
    return nudge
  return { ...current, ...(nudge.enabled === undefined ? {} : { enabled: nudge.enabled }) }
}

const LEGACY_LOW_RESOURCE_NAME = "Protect work when resources run low"
const LEGACY_LOW_RESOURCE_TEXT =
  "This instance is low on memory or disk headroom. Avoid starting memory- or disk-intensive work. " +
  "Use tool_search for resource status, then resource_status for the live figures and confirm recovery before resuming heavy work."

const migrateLowResource = (nudge: ConfigNudge.Info): ConfigNudge.Info => {
  if (
    nudge.id !== LOW_RESOURCE_ID ||
    nudge.name !== LEGACY_LOW_RESOURCE_NAME ||
    nudge.text !== LEGACY_LOW_RESOURCE_TEXT ||
    nudge.hook.type !== "resource-pressure" ||
    nudge.hook.level !== "either" ||
    nudge.script !== undefined
  )
    return nudge
  const current = defaults().find((item) => item.id === LOW_RESOURCE_ID)!
  return { ...current, ...(nudge.enabled === undefined ? {} : { enabled: nudge.enabled }) }
}

const LEGACY_DOOM_LOOP_TEXT =
  "Last 3 bash calls got same result. Don't loop - do better. Now is $(date '+%Y-%m-%d %A %H:%M:%S')."

const migrateDoomLoop = (nudge: ConfigNudge.Info): ConfigNudge.Info => {
  if (
    nudge.id !== DOOM_LOOP_ID ||
    nudge.text !== LEGACY_DOOM_LOOP_TEXT ||
    nudge.hook.type !== "repeated-tool" ||
    nudge.hook.tool !== "bash" ||
    nudge.hook.count !== 3 ||
    nudge.hook.kind !== "identical" ||
    nudge.script !== undefined
  )
    return nudge
  const current = defaults().find((item) => item.id === DOOM_LOOP_ID)!
  return {
    ...current,
    ...(nudge.enabled === undefined ? {} : { enabled: nudge.enabled }),
    ...(nudge.stuckDetected === undefined ? {} : { stuckDetected: nudge.stuckDetected }),
  }
}

const LEGACY_SESSION_RESTART_TEXT = "Session restarted. Recover and proceed."

const migrateSessionRestart = (nudge: ConfigNudge.Info): ConfigNudge.Info => {
  if (
    nudge.id !== SESSION_RESTART_ID ||
    nudge.name !== "Session restarted" ||
    nudge.text !== LEGACY_SESSION_RESTART_TEXT ||
    nudge.hook.type !== "session-restarted" ||
    nudge.script !== undefined
  )
    return nudge
  const current = defaults().find((item) => item.id === SESSION_RESTART_ID)!
  return { ...current, ...(nudge.enabled === undefined ? {} : { enabled: nudge.enabled }) }
}

const statedFields = (nudge: ConfigNudge.Info): Partial<ConfigNudge.Info> =>
  Object.fromEntries(Object.entries(nudge).filter(([, value]) => value !== undefined)) as Partial<ConfigNudge.Info>

export const refreshStoredDefault = (nudge: ConfigNudge.Info): ConfigNudge.Info => {
  const refreshed = migrateDoomLoop(migrateLowResource(migrateBloatedTodo(migrateSessionRestart(nudge))))
  const shipped = defaults().find((item) => item.id === refreshed.id)
  if (shipped === undefined) {
    if (refreshed.default !== true) return refreshed
    const { default: _staleBuildStamp, ...rest } = refreshed
    return rest
  }
  const untouched = refreshed.text !== undefined && (SHIPPED_TEXTS[refreshed.id] ?? []).includes(refreshed.text)
  return { ...shipped, ...statedFields(refreshed), ...(untouched ? { text: shipped.text } : {}), default: true }
}

export const RETIRED_HOOKS: ReadonlySet<ConfigNudge.Hook["type"]> = new Set(["introspection", "carry-on"])

export const withDefaults = (stored: ReadonlyArray<ConfigNudge.Info> | undefined): ReadonlyArray<ConfigNudge.Info> => {
  if (stored === undefined) return defaults()
  if (stored.length === 0) return stored
  const live = stored.filter((item) => !RETIRED_HOOKS.has(item.hook.type))
  const present = new Set(live.map((item) => item.id))
  return [...live.map(refreshStoredDefault), ...defaults().filter((item) => !present.has(item.id))]
}

export const validPattern = (pattern: string): boolean => {
  try {
    new RegExp(pattern, "i")
    return pattern.trim() !== ""
  } catch {
    return false
  }
}
