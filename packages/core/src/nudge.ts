export * as Nudge from "./nudge"

import { DEFAULT_PHRASES, announces } from "./announced-tool"
import path from "node:path"
import fs from "node:fs/promises"
import vm from "node:vm"
import type { ConfigNudge } from "./config/nudge"
import { validPattern } from "./nudge-definition"

export {
  defaults,
  withDefaults,
  JAVASCRIPT_TIME_ID,
  LOW_RESOURCE_ID,
  NEW_DAY_ID,
  BLOATED_TODO_ID,
  DOOM_LOOP_ID,
  FAILURE_STREAK_ID,
  STUCK_ID,
  SESSION_RESTART_ID,
  EMPTY_TURN_ID,
  ANNOUNCED_TOOL_ID,
  TEXTUAL_CALL_ID,
  GOAL_DRIVE_ID,
  CUT_REPLY_ID,
  UNFINISHED_SHELL_ID,
  FINISH_AUDIT_ID,
  QUALITY_FAILED_ID,
  EMPTY_TURN_WARNING_ID,
  MODEL_SUBSTITUTED_ID,
  MODEL_FIT_ID,
  QUALITY_UNPROVISIONED_ID,
  DELEGATE_CHECK_ID,
  PROJECT_OPTIMIZATION_ID,
  PROJECT_CLEANUP_ID,
  SCRATCH_CLEANUP_ID,
  WORKING_FOLDER_ID,
  STEP_REASONING_ID,
  STEP_TOOL_ID,
  STEP_ANSWER_ID,
  MARKDOWN_BUDGET_ID,
  refreshStoredDefault,
  validPattern,
} from "./nudge-definition"

export type Event =
  | {
      readonly type: "tool"
      readonly id: string
      readonly name: string
      readonly input: unknown
      readonly output?: unknown
      readonly phase?: "before" | "after"
    }
  | { readonly type: "compaction"; readonly id: string }
  | { readonly type: "file-edit"; readonly id: string; readonly path: string; readonly sizeBytes: number }
  | {
      readonly type: "resource"
      readonly level: "warning" | "floor"
      readonly bucket: string
      readonly detail?: ReadonlyArray<string>
    }
  | { readonly type: "clock"; readonly at: Date }
  | {
      readonly type: "repeated-tool"
      readonly id: string
      readonly name: string
      readonly input: string
      readonly count: number
      readonly kind: "identical" | "failure"
    }
  | { readonly type: "session-restarted"; readonly id: string }
  | { readonly type: "scratch-cleanup"; readonly id: string }
  | { readonly type: "working-folder"; readonly id: string; readonly listing: string }
  | { readonly type: "stuck"; readonly id: string }
  | { readonly type: "empty-turn"; readonly id: string; readonly count: number }
  | { readonly type: "announced-tool"; readonly id: string; readonly text: string }
  | { readonly type: "model-substituted"; readonly id: string; readonly values: Readonly<Record<string, string>> }
  | { readonly type: "model-fit"; readonly id: string; readonly values: Readonly<Record<string, string>> }
  | { readonly type: "quality-unprovisioned"; readonly id: string; readonly values: Readonly<Record<string, string>> }
  | { readonly type: "textual-call"; readonly id: string; readonly values: Readonly<Record<string, string>> }
  | { readonly type: "goal-drive"; readonly id: string; readonly values: Readonly<Record<string, string>> }
  | { readonly type: "cut-reply"; readonly id: string; readonly values: Readonly<Record<string, string>> }
  | { readonly type: "unfinished-shell"; readonly id: string; readonly values: Readonly<Record<string, string>> }
  | { readonly type: "finish-audit"; readonly id: string; readonly values: Readonly<Record<string, string>> }
  | { readonly type: "quality-failed"; readonly id: string; readonly values: Readonly<Record<string, string>> }
  | {
      readonly type: "step-tokens"
      readonly id: string
      readonly channel: "reasoning" | "answer" | "tool"
      readonly tokens: number
    }

export const harnessValues = (event: Event): Readonly<Record<string, string>> => ("values" in event ? event.values : {})

export const ambient = (event: Event): boolean => event.type === "clock" || event.type === "resource"

const TURN_DRIVING: ReadonlySet<Event["type"]> = new Set([
  "goal-drive",
  "cut-reply",
  "unfinished-shell",
  "finish-audit",
  "quality-failed",
])

export const drivesTurn = (event: Event): boolean => TURN_DRIVING.has(event.type)

export interface Match {
  readonly nudge: ConfigNudge.Info
  readonly occurrence: string
}

export interface ScopedDefinition {
  readonly nudge: ConfigNudge.Info
  readonly deliveryID: string
}

const printable = (value: unknown): string => {
  try {
    return typeof value === "string" ? value : (JSON.stringify(value) ?? "")
  } catch {
    return String(value)
  }
}

const pathsIn = (value: unknown): ReadonlyArray<string> => {
  if (typeof value !== "object" || value === null) return []
  const found: string[] = []
  for (const [key, child] of Object.entries(value)) {
    if ((key === "path" || key === "file" || key === "filePath" || key === "file_path") && typeof child === "string")
      found.push(child)
    else if (key === "patchText" && typeof child === "string")
      found.push(
        ...child.split("\n").flatMap((line) => {
          const target = /^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/.exec(line.trim())?.[1]?.trim()
          return target ? [target] : []
        }),
      )
    else if (typeof child === "object" && child !== null) found.push(...pathsIn(child))
  }
  return found
}

const extensionMatches = (candidate: string, configured: string) => {
  const expected = configured.trim().toLowerCase().replace(/^\./, "")
  return expected !== "" && path.extname(candidate).slice(1).toLowerCase() === expected
}

const toolWrites = new Set(["write", "write-hex", "edit", "apply_patch", "patch"])
const textToolWrites = new Set(["write", "edit", "apply_patch", "patch"])
const toolReads = new Set(["read", "read-hex", "glob", "grep"])

const toolCreates = new Set(["write", "write-hex", "apply_patch", "patch"])

export const MARKDOWN_BUDGET_DEFAULT_COUNT = 20

const MARKDOWN_EXCLUDED_DIRECTORIES = new Set(["node_modules", ".git", "tmp"])

const MARKDOWN_SCAN_LIMIT = 200_000

const isMarkdown = (candidate: string) => candidate.toLowerCase().endsWith(".md")

export const createdPaths = (event: Event): ReadonlyArray<string> => {
  if (event.type !== "tool" || !toolCreates.has(event.name)) return []
  if (event.name === "apply_patch" || event.name === "patch") {
    if (typeof event.input !== "object" || event.input === null || !("patchText" in event.input)) return []
    const patchText = (event.input as { patchText?: unknown }).patchText
    if (typeof patchText !== "string") return []
    return patchText.split("\n").flatMap((line) => {
      const target = /^\*\*\* Add File:\s*(.+)$/.exec(line.trim())?.[1]?.trim()
      return target ? [target] : []
    })
  }
  return pathsIn(event.input)
}

export const countProjectMarkdown = async (directory: string): Promise<number> => {
  let count = 0
  let scanned = 0
  const stack = [path.resolve(directory)]
  while (stack.length > 0 && scanned < MARKDOWN_SCAN_LIMIT) {
    const current = stack.pop()!
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      scanned += 1
      if (scanned > MARKDOWN_SCAN_LIMIT) break
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (!MARKDOWN_EXCLUDED_DIRECTORIES.has(entry.name)) stack.push(path.join(current, entry.name))
        continue
      }
      if (entry.isFile() && isMarkdown(entry.name)) count += 1
    }
  }
  return count
}

const projectRelative = (root: string, target: string): string | undefined => {
  const relative = path.relative(root, target)
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return undefined
  if (relative === "tmp" || relative.startsWith(`tmp${path.sep}`)) return undefined
  return relative
}

export const markdownBudgetGate = async (input: {
  readonly hook: Extract<ConfigNudge.Hook, { type: "markdown-budget" }>
  readonly event: Event
  readonly directory: string
}): Promise<{ readonly count: number } | undefined> => {
  if (input.event.type !== "tool") return undefined
  const root = path.resolve(input.directory)
  const limit = input.hook.count ?? MARKDOWN_BUDGET_DEFAULT_COUNT
  let creating = false
  for (const candidate of createdPaths(input.event)) {
    if (!isMarkdown(candidate)) continue
    const target = path.resolve(root, candidate)
    if (projectRelative(root, target) === undefined) continue
    const exists = await fs.stat(target).then(
      () => true,
      () => false,
    )
    if (!exists) {
      creating = true
      break
    }
  }
  if (!creating) return undefined
  const count = await countProjectMarkdown(root)
  return count > limit ? { count } : undefined
}


export const editedPaths = (event: Event, directory: string): ReadonlyArray<string> => {
  if (event.type !== "tool" || !textToolWrites.has(event.name)) return []
  if (
    typeof event.output !== "object" ||
    event.output === null ||
    !("type" in event.output) ||
    event.output.type !== "content"
  )
    return []
  return [...new Set(pathsIn(event.input).map((candidate) => path.resolve(directory, candidate)))]
}

export const fileEditEvents = async (
  paths: ReadonlyArray<string>,
  directory: string,
  occurrenceID: string,
): Promise<ReadonlyArray<Extract<Event, { type: "file-edit" }>>> => {
  const result: Array<Extract<Event, { type: "file-edit" }>> = []
  for (const editedPath of new Set(paths.map((candidate) => path.resolve(directory, candidate)))) {
    const file = await fs.stat(editedPath).catch(() => undefined)
    if (file?.isFile())
      result.push({
        type: "file-edit",
        id: `${occurrenceID}:${editedPath}`,
        path: editedPath,
        sizeBytes: file.size,
      })
  }
  return result
}

export const editedFileEvents = (event: Event, directory: string) =>
  fileEditEvents(editedPaths(event, directory), directory, event.type === "tool" ? event.id : "")

const minutes = (value: string): number | undefined => {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim())
  if (!match) return undefined
  const hour = Number(match[1])
  const minute = Number(match[2])
  return hour <= 23 && minute <= 59 ? hour * 60 + minute : undefined
}

export type ModelHook = Extract<ConfigNudge.Hook, { type: "ask" } | { type: "prompt" }>

export const isModelHook = (hook: ConfigNudge.Hook): hook is ModelHook => hook.type === "ask" || hook.type === "prompt"

export const answeredYes = (reply: string): boolean => /\byes\b/i.test(reply)

export const fencedBody = (reply: string): string | undefined => {
  const match = /```[^\n`]*\n([\s\S]*?)```/.exec(reply) ?? /```([\s\S]*?)```/.exec(reply)
  const body = match?.[1]?.trim()
  return body ? body : undefined
}

export const askPrompt = (question: string): string =>
  `Given the above, answer exactly "yes" or "no", if the below holds: ${question.trim()}`

export const bodyPrompt = (request: string): string =>
  `Given the above, generate a prompt fulfilling the below \`\`\`-quoted request\n\`\`\`\n${request.trim()}\n\`\`\`\n\nQuote result in "\`\`\`"`

export function matches(nudge: ConfigNudge.Info, event: Event): boolean {
  if (nudge.enabled === false || (nudge.text.trim() === "" && !nudge.script?.trim() && nudge.hook.type !== "prompt"))
    return false
  const hook = nudge.hook
  switch (hook.type) {
    case "text-match":
      if (event.type !== "tool" || !validPattern(hook.pattern)) return false
      return new RegExp(hook.pattern, "i").test(`${printable(event.input)}\n${printable(event.output)}`)
    case "write-match":
      if (event.type !== "tool" || !toolWrites.has(event.name) || !validPattern(hook.pattern)) return false
      return new RegExp(hook.pattern, "i").test(printable(event.input))
    case "tool-call":
      return event.type === "tool" && event.name === hook.tool && (hook.phase ?? "after") === (event.phase ?? "after")
    case "shell-command":
      return (
        event.type === "tool" &&
        event.name === "bash" &&
        (hook.phase ?? "after") === (event.phase ?? "after") &&
        validPattern(hook.pattern) &&
        typeof event.input === "object" &&
        event.input !== null &&
        "command" in event.input &&
        typeof event.input.command === "string" &&
        new RegExp(hook.pattern, "i").test(event.input.command)
      )
    case "mcp-call":
      return event.type === "tool" && event.name.startsWith(`${hook.server}_`)
    case "file-read":
      return (
        event.type === "tool" &&
        toolReads.has(event.name) &&
        pathsIn(event.input).some((file) => extensionMatches(file, hook.extension))
      )
    case "file-write":
      return (
        event.type === "tool" &&
        toolWrites.has(event.name) &&
        pathsIn(event.input).some((file) => extensionMatches(file, hook.extension))
      )
    case "javascript":
      if (event.type !== "file-edit" || hook.code.trim() === "") return false
      try {
        return (
          vm.runInNewContext(hook.code, { file: { path: event.path, sizeBytes: event.sizeBytes } }, { timeout: 20 }) ===
          true
        )
      } catch {
        return false
      }
    case "after-compaction":
      return event.type === "compaction"
    case "resource-pressure":
      return event.type === "resource" && (hook.level === "either" || hook.level === event.level)
    case "time-of-day": {
      if (event.type !== "clock") return false
      const after = minutes(hook.after)
      const before = minutes(hook.before)
      if (after === undefined || before === undefined) return false
      const now = event.at.getHours() * 60 + event.at.getMinutes()
      return after <= before ? now >= after && now < before : now >= after || now < before
    }
    case "new-day":
      return event.type === "clock"
    case "interval":
      return event.type === "clock" && Number.isFinite(hook.minutes) && hook.minutes >= 1
    case "script":
      return event.type === "clock" && hook.command.trim() !== ""
    case "repeated-tool":
      return (
        event.type === "repeated-tool" &&
        (hook.tool === undefined || hook.tool.trim() === "" || hook.tool === event.name) &&
        (hook.count === undefined || event.count >= hook.count) &&
        (hook.kind === undefined || hook.kind === event.kind)
      )
    case "session-restarted":
      return event.type === "session-restarted"
    case "model-substituted":
    case "model-fit":
    case "quality-unprovisioned":
    case "textual-call":
    case "goal-drive":
    case "cut-reply":
    case "unfinished-shell":
    case "finish-audit":
    case "quality-failed":
      return event.type === hook.type
    case "scratch-cleanup":
      return event.type === "scratch-cleanup"
    case "working-folder":
      return event.type === "working-folder"
    case "stuck":
      return event.type === "stuck"
    case "empty-turn":
      return event.type === "empty-turn" && (hook.count === undefined || event.count === hook.count)
    case "announced-tool":
      return event.type === "announced-tool" && announces(event.text, hook.phrases ?? DEFAULT_PHRASES) !== undefined
    case "markdown-budget":
      return false
    case "step-tokens":
      return event.type === "step-tokens" && event.channel === hook.channel && event.tokens >= hook.tokens
    case "ask":
    case "prompt":
      return event.type === "clock"
    case "introspection":
    case "carry-on":
      return false
  }
}

export const occurrence = (event: Event): string => {
  if (
    event.type === "tool" ||
    event.type === "compaction" ||
    event.type === "file-edit" ||
    event.type === "repeated-tool" ||
    event.type === "session-restarted" ||
    event.type === "scratch-cleanup" ||
    event.type === "working-folder" ||
    event.type === "stuck" ||
    event.type === "empty-turn" ||
    event.type === "announced-tool" ||
    event.type === "model-substituted" ||
    event.type === "model-fit" ||
    event.type === "quality-unprovisioned" ||
    event.type === "textual-call" ||
    event.type === "goal-drive" ||
    event.type === "cut-reply" ||
    event.type === "unfinished-shell" ||
    event.type === "finish-audit" ||
    event.type === "quality-failed" ||
    event.type === "step-tokens"
  )
    return `${event.type}:${event.id}`
  if (event.type === "resource") return `resource:${event.level}:${event.bucket}`
  const year = event.at.getFullYear()
  const month = String(event.at.getMonth() + 1).padStart(2, "0")
  const day = String(event.at.getDate()).padStart(2, "0")
  return `clock:${year}-${month}-${day}`
}

export const occurrenceFor = (nudge: ConfigNudge.Info, event: Event): string =>
  event.type === "clock" && nudge.hook.type === "interval"
    ? `interval:${Math.floor(event.at.getTime() / (nudge.hook.minutes * 60_000))}`
    : event.type === "clock" && isModelHook(nudge.hook)
      ?
        `model:${event.at.getTime()}`
      : occurrence(event)

export const periodic = (occurrence: string): boolean =>
  occurrence.startsWith("clock:") ||
  occurrence.startsWith("resource:") ||
  occurrence.startsWith("interval:") ||
  occurrence.startsWith("scratch-cleanup:")

export const QUIET_INTERVAL_MS = 30 * 60_000

export const deliverable = (input: {
  readonly prior: Readonly<{ occurrence: string; firedAt: number }>
  readonly occurrence: string
  readonly spammable: boolean
  readonly now: number
  readonly compactedAfter: boolean
}): boolean => {
  if (input.prior.occurrence === input.occurrence) return false
  if (input.spammable) return true
  if (!periodic(input.occurrence) && input.now - input.prior.firedAt < QUIET_INTERVAL_MS) return false
  if (!periodic(input.occurrence) && !input.compactedAfter) return false
  return true
}

export const select = (definitions: readonly ConfigNudge.Info[], event: Event): ReadonlyArray<Match> =>
  definitions
    .filter((nudge) => matches(nudge, event))
    .map((nudge) => ({ nudge, occurrence: occurrenceFor(nudge, event) }))

export const prompt = (nudge: ConfigNudge.Info, event?: Event): string =>
  [
    `Nudge — ${nudge.name}: ${nudge.text.trim()}`,
    `Will recur; to disable call nudge({"op":"disable","id":${JSON.stringify(nudge.id)}}).`,
    ...(event?.type === "resource" && event.detail?.length ? ["Current resource status:", ...event.detail] : []),
  ].join("\n")
