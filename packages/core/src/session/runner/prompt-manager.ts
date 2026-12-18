export * as PromptManager from "./prompt-manager"

import { displayPath } from "../../util/path"
import { taskOrNone } from "../../coordination/task"
import { OfficerPrompt } from "../../officer-prompt"


export type Kind = "agent" | "chat" | "human"

export interface Input {
  readonly kind: Kind
  readonly name?: string | undefined
  readonly title?: string | undefined
  readonly superior?: string | undefined
  readonly subordinates: readonly Subordinate[]
  readonly task?: string | undefined
  readonly taskBoard: boolean
  readonly checklist?: string | undefined
  readonly personality?: string | undefined
  readonly jobInstructions?: string | undefined
  readonly os: string
  readonly kernelRelease: string
  readonly arch: string
  readonly shell: string
  readonly owner: string
  readonly scratch?: string | undefined
  readonly goal?: string | undefined
  readonly unattended: boolean
  readonly memoText?: string | undefined
  readonly project?: string | undefined
  readonly projectFiles?: readonly string[] | undefined
  readonly workLog?: string | undefined
  readonly viscerals?: string | undefined
  readonly toolsAsViscerals?: boolean
  readonly senses?: string | undefined
}

export const PROJECT_LIST_BUDGET = 2048

// Lines that describe the runtime rather than instruct the agent. They carry nothing the agent can
// act on, and they move for reasons outside the conversation -- a new build, a copied app folder, a
// different instance serving the same database. Telling the agent costs a context edit, so a change
// confined to these is recorded and not announced.
const ENVIRONMENT_LINE = [/^This instance runs on /, /^Shell: /]

export const environmentOnly = (previous: string, current: string): boolean => {
  if (previous === current) return false
  const strip = (text: string) =>
    text
      .split("\n")
      .filter((line) => !ENVIRONMENT_LINE.some((pattern) => pattern.test(line)))
      .join("\n")
  return strip(previous) === strip(current)
}

export const renderProjectFiles = (files: readonly string[]): string => {
  const shown: string[] = []
  let bytes = 0
  let truncated = false
  for (const name of files) {
    const cost = Buffer.byteLength(name, "utf8") + 2
    if (bytes + cost > PROJECT_LIST_BUDGET) {
      truncated = true
      break
    }
    shown.push(name)
    bytes += cost
  }
  const body = shown.join(", ")
  if (!truncated) return body
  return `${body}\n<use ls to list the rest>`
}

export const renderMemos = (memoText: string | undefined): string | undefined => {
  const body = memoText?.trim()
  if (body === undefined || body.length === 0) return undefined
  return ["# memo_set memos", body].join("\n")
}

export interface Subordinate {
  readonly name: string
  readonly task?: string | undefined
}

const renderSubordinates = (subordinates: readonly Subordinate[]): string =>
  subordinates.length === 0
    ? "You have no subordinates."
    : `Your subordinates are ${subordinates
        .map((subordinate) => `${subordinate.name} (task: ${taskOrNone(subordinate.task)})`)
        .join(", ")}.`

const TOOL_SEARCH = `Your tool list is PARTIAL. To reach other tools, call tool_search with a plain-language description of the capability you need (for example "read a sqlite database", "take a screenshot", "send a message"). It returns their complete schemas; then call the tool you want by its exact name. When asked what you can do, or when no listed tool fits the task, search before you answer or decline. Answering from the listed tools alone will be wrong.`

export const VISCERALS_ARE_NOT_TOOLS =
  "Viscerals, described at the end, are not tools: never search for one, and no tool or shell runs one; you just write it."

const PREAMBLE_REST = [
  "Use `memo_set NAME VALUE` and `memo_clear NAME` to set important durable memos surviving compactions of this chat; they end when the chat is cleared, so they are not where things to remember beyond this chat go.",
  "Unless superior orders, never edit AGENTS.md or add notes comments stories into project's files - git has history. Maintain todo files 50kb capped. Prune cruft move obsolete files to ./attic",
]

const colleagueLine = (ask: string) =>
  `Use colleague to delegate to subordinates or message your superior. The instance operator is a Human-mode colleague too, addressed by their name; Nova and other officers reporting directly to the operator may ask them questions with ${ask}. Such a question waits in their inbox until they answer it. Sending a question never blocks: continue independent work, without polling or stopping merely to wait for a reply.`

const NATIVE_COLLEAGUE = colleagueLine("colleague({op: 'ask', colleague: '<operator name>', message: '...'})")

const VISCERAL_COLLEAGUE = colleagueLine("~colleague ask <operator name> `...`~")

export const AGENT_PREAMBLE = [TOOL_SEARCH, ...PREAMBLE_REST, NATIVE_COLLEAGUE].join("\n\n")

export const TOOLS_ARE_VISCERALS =
  "You use tools only by writing viscerals, a syntax described at the end and unlike any tool-call format you know: " +
  "<tool_call>, XML or JSON calls do nothing here. Your tool list is PARTIAL: ~tool_search <capability>~ finds the rest, " +
  "e.g. ~tool_search `read a sqlite database`~. When asked what you can do, or when no listed tool fits, search before you answer or decline."

export const preambleOf = (viscerals: boolean, toolsAsViscerals = false): string =>
  toolsAsViscerals
    ? [TOOLS_ARE_VISCERALS, ...PREAMBLE_REST, VISCERAL_COLLEAGUE].join("\n\n")
    : viscerals
      ? [`${TOOL_SEARCH} ${VISCERALS_ARE_NOT_TOOLS}`, ...PREAMBLE_REST, NATIVE_COLLEAGUE].join("\n\n")
      : AGENT_PREAMBLE

export const generate = (input: Input): string => {
  if (input.kind === "human") return ""
  const personality = input.personality?.trim() ?? ""
  const viscerals = input.viscerals?.trim() ?? ""
  if (input.kind === "chat")
    return [personality, input.jobInstructions?.trim() ?? "", viscerals].filter((block) => block.length > 0).join("\n\n")

  const job = input.jobInstructions?.trim()
  const blocks: string[] = [
    OfficerPrompt.personalityOf(personality),
    preambleOf(viscerals.length > 0, input.toolsAsViscerals === true),
  ]
  blocks.push(
    [
      `This instance runs on ${input.os} ${input.kernelRelease} / ${input.arch}.`,
      `Shell: ${displayPath(input.shell)}`,
      "",
      `Instance operator is ${input.owner}.`,
      `${input.owner} writes to you in this chat: a message with no mark is ${input.owner}, here and now. Anything automated is marked: a ~name~ output, an [Automated NovaClaw check], or a [from ...] header.`,
      `Your name is ${input.name ?? input.owner}.${input.title === undefined ? "" : ` Your job title is ${input.title}.`}`,
      `Your superior is ${input.superior ?? input.owner}`,
      renderSubordinates(input.subordinates),
      `Job Instructions: ${job ?? ""}`,
    ].join("\n"),
  )
  if (input.scratch !== undefined && input.scratch.trim().length > 0)
    blocks.push(
      `${displayPath(input.scratch)} is your private intermediate files workspace; don't litter project's folder.`,
    )
  if (input.unattended && (input.goal?.trim() ?? "").length > 0)
    blocks.push(`Your durable goal, set for you by whoever assigned this work:\n\n${input.goal!.trim()}`)
  if (input.taskBoard) blocks.push(`Your task - set/clear with coordination tool: ${taskOrNone(input.task)}.`)
  if (input.checklist !== undefined && input.checklist.trim().length > 0) blocks.push(input.checklist.trim())
  if (input.project !== undefined && input.project.trim().length > 0) {
    const listing = (input.projectFiles ?? []).length === 0 ? "" : renderProjectFiles(input.projectFiles!)
    blocks.push(
      listing.length === 0
        ? `Your project is ${displayPath(input.project)}`
        : `Your project is ${displayPath(input.project)}\nIt has following files:\n${listing}`,
    )
  }
  if (input.workLog !== undefined && input.workLog.trim().length > 0)
    blocks.push(`Earlier work-log: ${displayPath(input.workLog)}`)
  const memos = renderMemos(input.memoText)
  if (memos !== undefined) blocks.push(memos)
  blocks.push(input.senses?.trim() ?? "")
  blocks.push(viscerals)
  return blocks.filter((block) => block.length > 0).join("\n\n")
}
