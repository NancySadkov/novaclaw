export * as VisceralTools from "./tools"

import { Effect } from "effect"
import { recoverToolCallsFromText } from "@novaclaw/llm"
import { Visceral } from "../visceral"
import { VisceralScan } from "./scan"

export const SHELL = "shell"
export const SHELL_TOOL = "bash"
export const SHELL_SOFT_DEADLINE_MS = 3_000
export const SYSTEM = "system"
export const PROMPT_TITLE = "# Tools as viscerals"
const ABOUT_CHARS = 220

export interface ToolShape {
  readonly name: string
  readonly description: string
  readonly inputSchema: unknown
}

export interface Param {
  readonly name: string
  readonly type: string
  readonly required: boolean
}

export interface Op {
  readonly name: string
  readonly params: readonly Param[]
}

export interface Ops {
  readonly key: string
  readonly list: readonly Op[]
}

export interface ToolVisceral extends Visceral.Definition {
  readonly tool: string
  readonly toolParams: readonly Param[]
  readonly ops?: Ops
}

export type Native =
  | { readonly name: string; readonly input: Record<string, unknown>; readonly visceral?: string }
  | { readonly problem: string }

export interface CommandVisceral extends ToolVisceral {
  readonly command: true
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

export const paramsOf = (inputSchema: unknown): readonly Param[] => {
  const schema = record(inputSchema)
  const properties = record(schema["properties"])
  const required = new Set(Array.isArray(schema["required"]) ? schema["required"].map(String) : [])
  const typeOf = (property: unknown): string => {
    const shape = record(property)
    const type = shape["type"]
    if (typeof type === "string") return type
    if (Array.isArray(type)) return String(type.find((entry) => entry !== "null") ?? "string")
    if (Array.isArray(shape["enum"])) return "string"
    const anyOf = Array.isArray(shape["anyOf"]) ? shape["anyOf"] : Array.isArray(shape["oneOf"]) ? shape["oneOf"] : []
    const first = anyOf.map(typeOf).find((entry) => entry !== "null")
    return first ?? "string"
  }
  const params = Object.entries(properties).map(([name, property]) => ({ name, type: typeOf(property), required: required.has(name) }))
  return [...params.filter((param) => param.required), ...params.filter((param) => !param.required)]
}

const resolved = (schema: unknown, root: Record<string, unknown>): Record<string, unknown> => {
  const ref = record(schema)["$ref"]
  return typeof ref === "string" ? record(record(root["$defs"])[ref.split("/").at(-1)!]) : record(schema)
}

const fixedValues = (variant: Record<string, unknown>, key: string): readonly string[] | undefined => {
  const property = record(record(variant["properties"])[key])
  if (typeof property["const"] === "string") return [property["const"]]
  const values = property["enum"]
  return Array.isArray(values) && values.length > 0 && values.every((value) => typeof value === "string") ? values : undefined
}

export const opsOf = (inputSchema: unknown): Ops | undefined => {
  const root = record(inputSchema)
  const alternatives = Array.isArray(root["anyOf"]) ? root["anyOf"] : Array.isArray(root["oneOf"]) ? root["oneOf"] : []
  const variants = alternatives.map((variant) => resolved(variant, root))
  if (variants.length < 2) return undefined
  const key = Object.keys(record(variants[0]!["properties"])).find((name) =>
    variants.every((variant) => fixedValues(variant, name) !== undefined),
  )
  if (key === undefined) return undefined
  const list = variants.flatMap((variant) =>
    fixedValues(variant, key)!.map((name) => ({ name, params: paramsOf(variant).filter((param) => param.name !== key) })),
  )
  return { key, list }
}

const firstSentence = (description: string): string => {
  const flat = description.replace(/\s+/g, " ").trim()
  const sentence = /^.*?[.!?](?=\s|$)/.exec(flat)?.[0] ?? flat
  return sentence.length > ABOUT_CHARS ? `${sentence.slice(0, ABOUT_CHARS - 1)}…` : sentence
}

const coerce = (param: Param, value: string): { readonly value: unknown } | { readonly problem: string } => {
  if (param.type === "number" || param.type === "integer") {
    const number = Number(value.trim())
    return Number.isFinite(number) ? { value: number } : { problem: `${param.name} must be a number, not \`${value}\`` }
  }
  if (param.type === "boolean") {
    const word = value.trim().toLowerCase()
    if (word === "true" || word === "yes") return { value: true }
    if (word === "false" || word === "no") return { value: false }
    return { problem: `${param.name} must be true or false, not \`${value}\`` }
  }
  if (param.type === "array" || param.type === "object") {
    try {
      return { value: JSON.parse(value) }
    } catch {
      return { problem: `${param.name} must be JSON, best in a \`\`\`json fenced block on the next line` }
    }
  }
  return { value }
}

const NAMED = /^\[?([A-Za-z_][\w]*)=([^]*?)\]?$/

const FLAG = /^--([A-Za-z_][\w-]*)(?:=([^]*))?$/

const flatName = (name: string): string => name.replace(/[-_]/g, "").toLowerCase()

const BOOLEAN_WORD = /^(true|false|yes|no)$/i

const inPlace = (
  open: readonly Param[],
  positional: readonly string[],
): { readonly input: Record<string, unknown> } | { readonly problem: string } => {
  if (positional.length > open.length)
    return {
      problem:
        `too many arguments; it takes ${open.map((param) => param.name).join(", ")}` +
        (open.some((param) => param.type === "string")
          ? ". Text with spaces, quotes or backticks goes in a fenced block that starts on the next line and closes on a line of its own, with more backticks than the text holds"
          : ""),
    }
  const input: Record<string, unknown> = {}
  for (const [index, arg] of positional.entries()) {
    const param = open[index]!
    const coerced = coerce(param, arg)
    if ("problem" in coerced) return { problem: coerced.problem }
    input[param.name] = coerced.value
  }
  return { input }
}

export const inputOf = (
  params: readonly Param[],
  call: VisceralScan.Call,
  from = 0,
): Native | { readonly input: Record<string, unknown> } => {
  const byName = new Map(params.map((param) => [param.name, param]))
  const byFlag = new Map(params.map((param) => [flatName(param.name), param]))
  const input: Record<string, unknown> = {}
  const positional: string[] = []
  let firstQuoted = false
  const setNamed = (param: Param, value: string): string | undefined => {
    const coerced = coerce(param, value)
    if ("problem" in coerced) return coerced.problem
    input[param.name] = coerced.value
    return undefined
  }
  for (let index = from; index < call.args.length; index++) {
    const arg = call.args[index]!
    const quoted = call.quoted?.[index] === true
    const flag = quoted ? null : FLAG.exec(arg)
    const flagged = flag === null ? undefined : byFlag.get(flatName(flag[1]!))
    if (flag !== null && flagged !== undefined) {
      const next = call.args[index + 1]
      const value =
        flag[2] !== undefined
          ? flag[2]
          : flagged.type === "boolean"
            ? next !== undefined && BOOLEAN_WORD.test(next) ? call.args[++index]! : "true"
            : next === undefined ? undefined : call.args[++index]!
      if (value === undefined) return { problem: `--${flag[1]} needs a value` }
      const problem = setNamed(flagged, value)
      if (problem !== undefined) return { problem }
      continue
    }
    const named = quoted ? null : NAMED.exec(arg)
    const param = named === null ? undefined : byName.get(named[1]!)
    if (named !== null && param !== undefined) {
      const problem = setNamed(param, named[2]!)
      if (problem !== undefined) return { problem }
    } else {
      positional.push(arg)
      if (positional.length === 1) firstQuoted = quoted
    }
  }
  const open = params.filter((param) => !(param.name in input))
  const openRequired = open.filter((param) => param.required)
  const sole = openRequired.length === 1 ? openRequired[0]! : undefined
  const joinable = sole !== undefined && (!firstQuoted || open.length === 1) && positional.length > 1
  const unnamed = Object.keys(input).length === 0
  if (joinable && sole.type === "string") input[sole.name] = unnamed ? rawArgument(call, from) : positional.join(" ")
  else {
    const at = open.findIndex((param) => param.type === "array" || param.type === "object")
    const tail = unnamed && at >= 0 && at < positional.length ? coerce(open[at]!, rawArgument(call, from + at)) : undefined
    const head = tail !== undefined && "value" in tail ? inPlace(open.slice(0, at), positional.slice(0, at)) : undefined
    const placed =
      tail !== undefined && "value" in tail && head !== undefined && "input" in head
        ? { input: { ...head.input, [open[at]!.name]: tail.value } }
        : inPlace(open, positional)
    if ("problem" in placed) return { problem: tail !== undefined && "problem" in tail ? tail.problem : placed.problem }
    Object.assign(input, placed.input)
  }
  const missing = params.filter((param) => param.required && !(param.name in input)).map((param) => param.name)
  if (missing.length > 0) return { problem: `missing ${missing.join(", ")}` }
  return { input }
}

export const rawArgument = (call: VisceralScan.Call, skipWords = 0): string => {
  const opening = call.source.indexOf(call.name) + call.name.length
  const whole = call.source
    .slice(opening, call.source.endsWith(VisceralScan.MARK) ? -VisceralScan.MARK.length : undefined)
    .replace(/^\(([^]*)\)$/, "$1")
    .trim()
  const body = skipWords === 0 ? whole : whole.split(/\s+/).length <= skipWords ? "" : whole.replace(new RegExp(`^(?:\\S+\\s+){${skipWords}}`), "")
  const fenced = /^(`{3,})[\w+.-]*\n([^]*?)\n?\1$/.exec(body)
  if (fenced !== null) return fenced[2]!
  const ticked = /^`([^`]*)`$/.exec(body)
  return ticked === null ? body : ticked[1]!
}

const shellVisceral = (tool: ToolShape): ToolVisceral => ({
  name: SHELL,
  tool: tool.name,
  toolParams: [{ name: "command", type: "string", required: true }],
  arity: { atLeast: 1 },
  params: ["<command>"],
  example: ["ls -la"],
  about:
    "runs a shell command and answers with its output. " +
    `Past ${SHELL_SOFT_DEADLINE_MS / 1000} s it goes on in the background: you get its job number at once, and a ${VisceralScan.write(SYSTEM, [])} note when it ends; ` +
    `${VisceralScan.MARK}shell <job> wait${VisceralScan.MARK} waits for it, ${VisceralScan.MARK}shell <job> stop${VisceralScan.MARK} ends it`,
  answers: "value",
  handsOver: true,
  run: (_args, _host, call) => Effect.succeed(Visceral.failed(problemOf(nativeShell(call)) ?? "it runs as a tool here")),
})

const JOB_CONTROL = /^(job_\w+)(?:\s+(status|wait|stop))?$/

export const jobCall = (job: string, action: "wait" | "stop"): string => VisceralScan.write(SHELL, [`${job} ${action}`], true)

const nativeShell = (call: VisceralScan.Call): Native => {
  const command = rawArgument(call)
  const control = JOB_CONTROL.exec(command)
  if (control !== null) return { name: SHELL_TOOL, input: { job: control[1]!, action: control[2] ?? "status" } }
  return command === ""
    ? { problem: "write the command, e.g. ~shell `ls -la`~" }
    : { name: SHELL_TOOL, input: { command, timeout: SHELL_SOFT_DEADLINE_MS } }
}

const problemOf = (native: Native): string | undefined => ("problem" in native ? native.problem : undefined)

const usageParams = (params: readonly Param[]): readonly string[] =>
  params.map((param) => (param.required ? `<${param.name}>` : `[${param.name}=<${param.type}>]`))

const opUsage = (op: Op): string =>
  [op.name, ...op.params.map((param) => (param.required ? `<${param.name}>` : `[${param.name}=]`))].join(" ")

const OP_LIST = "<op> …"

const opVisceral = (tool: ToolShape, ops: Ops): ToolVisceral => ({
  name: tool.name,
  tool: tool.name,
  toolParams: [],
  ops,
  arity: { atLeast: 1 },
  params: [OP_LIST],
  example: [],
  about: `${firstSentence(tool.description)} Ops: ${ops.list.map(opUsage).join(" | ")}`,
  answers: "value",
  handsOver: true,
  run: (_args, _host, call) =>
    Effect.succeed(Visceral.failed(problemOf(nativeOp(tool.name, ops, call)) ?? "it runs as a tool here")),
})

const nativeOp = (tool: string, ops: Ops, call: VisceralScan.Call): Native => {
  const first = call.args[0] ?? ""
  const named = NAMED.exec(first) ?? FLAG.exec(first)
  const chosen = named !== null && named[1] === ops.key ? (named[2] ?? "") : first
  const op = ops.list.find((candidate) => candidate.name === chosen)
  if (op === undefined) return { problem: `start with the op, one of: ${ops.list.map((candidate) => candidate.name).join(", ")}` }
  const mapped = inputOf(op.params, call, 1)
  return "input" in mapped ? { name: tool, input: { [ops.key]: op.name, ...mapped.input } } : mapped
}

export const visceralOf = (tool: ToolShape): ToolVisceral => {
  if (tool.name === SHELL_TOOL) return shellVisceral(tool)
  const ops = opsOf(tool.inputSchema)
  if (ops !== undefined) return opVisceral(tool, ops)
  const toolParams = paramsOf(tool.inputSchema)
  return {
    name: tool.name,
    tool: tool.name,
    toolParams,
    arity: { atLeast: toolParams.filter((param) => param.required).length },
    params: usageParams(toolParams),
    example: [],
    about: firstSentence(tool.description),
    answers: "value",
    handsOver: true,
    run: (_args, _host, call) => {
      const problem = problemOf(nativeOf(toolParams, tool.name, call))
      return Effect.succeed(Visceral.failed(problem === undefined ? "it runs as a tool here" : `${problem}; write it as ${VisceralScan.MARK}${VisceralScan.write(tool.name, usageParams(toolParams), true)}${VisceralScan.MARK}`))
    },
  }
}

const nativeOf = (params: readonly Param[], tool: string, call: VisceralScan.Call): Native => {
  const mapped = inputOf(params, call)
  return "input" in mapped ? { name: tool, input: mapped.input } : mapped
}

const VISCERAL_NAME = /^[a-z_]+$/

export const definitions = (tools: readonly ToolShape[], taken: readonly Visceral.Definition[]): readonly ToolVisceral[] => {
  const used = new Set(taken.map((definition) => definition.name))
  return tools.flatMap((tool) => {
    const visceral = visceralOf(tool)
    if (used.has(visceral.name) || !VISCERAL_NAME.test(visceral.name)) return []
    used.add(visceral.name)
    return [visceral]
  })
}

const nativeCommand = (call: VisceralScan.Call): Native => {
  const closed = call.source.endsWith(VisceralScan.MARK) && call.source.length > VisceralScan.MARK.length
  const inner = call.source.slice(VisceralScan.MARK.length, closed ? -VisceralScan.MARK.length : undefined).trim()
  const command = call.name === VisceralScan.QUOTED_COMMAND ? inner.replace(/^`([^`\n]+)`/, "$1") : inner
  return command === ""
    ? { problem: "write the command, e.g. ~ls -la~" }
    : { name: SHELL_TOOL, input: { command, timeout: SHELL_SOFT_DEADLINE_MS }, visceral: SHELL }
}

const commandVisceral = (name: string): CommandVisceral => ({
  name,
  command: true,
  tool: SHELL_TOOL,
  toolParams: [{ name: "command", type: "string", required: true }],
  arity: { atLeast: 0 },
  params: [],
  example: [],
  about: "",
  answers: "value",
  handsOver: true,
  run: (_args, _host, call) => Effect.succeed(Visceral.failed(problemOf(nativeCommand(call)) ?? "it runs as a tool here")),
})

export const commandDefinitions = (
  commands: readonly string[],
  taken: readonly Visceral.Definition[],
): readonly CommandVisceral[] => {
  if (!taken.some((definition) => definition.name === SHELL)) return []
  const used = new Set(taken.map((definition) => definition.name))
  const named = commands.filter((command) => !used.has(command)).map(commandVisceral)
  return [...named, commandVisceral(VisceralScan.QUOTED_COMMAND)]
}

export const isToolVisceral = (definition: Visceral.Definition): definition is ToolVisceral => "tool" in definition

export const isCommandVisceral = (definition: Visceral.Definition): definition is CommandVisceral => "command" in definition

export const native = (tools: readonly ToolVisceral[], call: VisceralScan.Call): Native | undefined => {
  const tool = tools.find((candidate) => candidate.name === call.name)
  if (tool === undefined) return undefined
  if (call.problem !== undefined) return { problem: call.problem }
  if (isCommandVisceral(tool)) return nativeCommand(call)
  if (tool.ops !== undefined) return nativeOp(tool.tool, tool.ops, call)
  return tool.name === SHELL ? nativeShell(call) : nativeOf(tool.toolParams, tool.tool, call)
}

export const opening = (
  tools: readonly ToolVisceral[],
  name: string,
): { readonly name: string; readonly visceral: string } | undefined => {
  const tool = tools.find((candidate) => candidate.name === name)
  if (tool === undefined) return undefined
  return isCommandVisceral(tool) ? { name: SHELL_TOOL, visceral: SHELL } : { name: tool.tool, visceral: tool.name }
}

export interface Line {
  readonly name: string
  readonly params: readonly string[]
  readonly about: string
}

const exampleTurn = (lines: readonly Line[]): readonly string[] => {
  const names = new Set(lines.map((line) => line.name))
  const step = names.has("read")
    ? { thought: "The error comes from vars.py, so I read it before changing anything.", reply: "Reading vars.py.", call: VisceralScan.write("read", ["lib/vars.py"]) }
    : names.has(SHELL)
      ? { thought: "I need to see what the folder holds before going on.", reply: "Listing the folder.", call: VisceralScan.write(SHELL, ["ls -la"]) }
      : undefined
  return step === undefined
    ? []
    : [`Example turn. Thinking: ${step.thought} Reply: ${step.reply} ${step.call}`]
}

export const promptSection = (all: readonly ToolVisceral[], bin?: string): string | undefined =>
  linesSection(
    all.filter((tool) => !isCommandVisceral(tool)),
    { commands: all.some(isCommandVisceral), ...(bin === undefined ? {} : { bin }) },
  )

export const linesSection = (
  lines: readonly Line[],
  options: { readonly commands: boolean; readonly bin?: string },
): string | undefined => {
  if (lines.length === 0) return undefined
  const bin = options.bin
  const block = "```"
  const commands = options.commands
    ? [
        `Every command on your PATH is a visceral too: ${VisceralScan.write("git", ["status"], true)} runs \`git status\` in the shell, like ${VisceralScan.write(SHELL, ["`git status`"], true)}. ` +
          `When a command shares a visceral's name, put the command in backticks: ${VisceralScan.MARK}\`touch\` <file>${VisceralScan.MARK} runs the shell, while ${VisceralScan.write("touch", [], true)} stays the visceral.` +
          (bin === undefined ? "" : ` A script you save in ${bin} becomes a visceral of its own from your next step.`),
      ]
    : []
  return [
    PROMPT_TITLE,
    `Your tools are viscerals: write ${VisceralScan.write("name", ["argument"])} in your thinking or reply and it runs; you stop there and go on once its output is back. ` +
      `Required arguments in order, space-separated, one holding spaces in backticks; optional ones as name=value. ` +
      `Text with several lines goes in a ${block} fenced block inside the visceral, each block filling the next argument; the closing ${VisceralScan.MARK} comes after the last block. ` +
      `JSON arguments (lists, objects) go in a ${block}json block. ` +
      `Saying you will use a tool does nothing: write the visceral itself, right where you would act. ` +
      `Its output reaches you in the next message, as ${VisceralScan.write("name", [])} Output: from the tool itself. Never write such output yourself: only the tool can. ` +
      `A reply that does not end with a visceral ends your turn, and nothing runs until someone writes to you.`,
    ...exampleTurn(lines),
    `An edit has this shape, with your own path and lines in place of the <...>:`,
    `${VisceralScan.MARK}edit <path>`,
    block,
    `<old lines>`,
    block,
    block,
    `<new lines>`,
    block,
    VisceralScan.MARK,
    ...commands,
    ...lines.map((line) => `${VisceralScan.write(line.name, line.params, true)} ${line.about}`),
  ].join("\n")
}

export interface Ended {
  readonly id: string
  readonly pid?: number
  readonly exit?: number
  readonly interrupted: boolean
  readonly elapsedMs: number
  readonly output: string
}

export const NOTE_CHARS = 380

export const endedNote = (ended: Ended): string => {
  const how = ended.interrupted ? "was stopped" : `ended with exit code ${ended.exit ?? "unknown"}`
  const head = `job ${ended.id}${ended.pid === undefined ? "" : ` (pid ${ended.pid})`} ${how} after ${Math.round(ended.elapsedMs / 1000)} s`
  const tail = ended.output.replace(/\s+/g, " ").trim()
  const room = NOTE_CHARS - head.length - 40
  const shown = tail.length > room ? `…${tail.slice(tail.length - room + 1)}` : tail
  const said = shown === "" ? `${head}; no output` : `${head}; output ends: ${shown}`
  return `${VisceralScan.MARK}${SYSTEM} ${VisceralScan.QUOTE}${said.replaceAll(VisceralScan.QUOTE, "'")}${VisceralScan.QUOTE}${VisceralScan.MARK}`
}

const fencedArgument = (value: string): string => {
  const longest = Math.max(2, ...[...value.matchAll(/`+/g)].map((run) => run[0].length))
  const fence = "`".repeat(longest + 1)
  return `\n${fence}\n${value.replace(/\n$/, "")}\n${fence}\n`
}

export const callText = (name: string, input: unknown): string => {
  const values = name === SHELL ? [record(input)["command"]] : Object.values(record(input))
  const args = values.map((value) => (typeof value === "string" ? value : JSON.stringify(value) ?? ""))
  const firstBlock = args.findIndex((arg) => arg.includes("\n"))
  if (firstBlock < 0) return VisceralScan.write(name, args)
  const head = VisceralScan.write(name, args.slice(0, firstBlock)).slice(0, -VisceralScan.MARK.length)
  return `${head}${args.slice(firstBlock).map(fencedArgument).join("")}${VisceralScan.MARK}`
}

const asArgument = (value: unknown): string => (typeof value === "string" ? value : (JSON.stringify(value) ?? ""))

const needsBlock = (value: string): boolean => /[\n`]/.test(value)

const sameArgument = (written: unknown, read: unknown): boolean => asArgument(written) === asArgument(read)

export const writtenCall = (tool: ToolVisceral, input: Record<string, unknown>): string | undefined => {
  const op = tool.ops?.list.find((candidate) => candidate.name === input[tool.ops!.key])
  if (tool.ops !== undefined && op === undefined) return undefined
  const params = op?.params ?? tool.toolParams
  const lead = op === undefined ? [] : [op.name]
  const present = params.filter((param) => input[param.name] !== undefined && input[param.name] !== null)
  const required = params.filter((param) => param.required)
  if (required.some((param) => !present.includes(param))) return undefined
  const optional = present.filter((param) => !param.required).map((param) => [param.name, asArgument(input[param.name])] as const)
  if (optional.some(([, value]) => needsBlock(value))) return undefined
  const positional = required.map((param) => asArgument(input[param.name]))
  const named = optional.map(([name, value]) => (/[\s"']/.test(value) || value === "" ? `${name}=\`${value}\`` : `${name}=${value}`))
  const shaped = (firstBlock: number): string => {
    const inline = firstBlock < 0 ? positional : positional.slice(0, firstBlock)
    const blocks = firstBlock < 0 ? [] : positional.slice(firstBlock)
    const head = VisceralScan.write(tool.name, [...lead, ...inline]).slice(0, -VisceralScan.MARK.length)
    return `${[head, ...named].join(" ")}${blocks.map(fencedArgument).join("")}${VisceralScan.MARK}`
  }
  const readsBack = (text: string): boolean => {
    const [call] = VisceralScan.calls(text, Visceral.arityOf([tool]))
    const read = call === undefined ? undefined : native([tool], call)
    return read !== undefined && !("problem" in read) && present.every((param) => sameArgument(input[param.name], read.input[param.name]))
  }
  const natural = positional.findIndex(needsBlock)
  const forms = [natural, ...(natural < 0 && positional.length > 0 ? [positional.length - 1] : [])]
  return forms.map(shaped).find(readsBack)
}

export const transcribe = (tools: readonly ToolVisceral[], markup: string): string | undefined => {
  const named = tools.filter((tool) => !isCommandVisceral(tool))
  const [recovered] = recoverToolCallsFromText(`<tool_call>${markup}</tool_call>`, named.map((tool) => tool.tool))
  const tool = recovered === undefined ? undefined : named.find((candidate) => candidate.tool === recovered.name)
  if (recovered === undefined || tool === undefined) return undefined
  try {
    return writtenCall(tool, record(JSON.parse(recovered.arguments)))
  } catch {
    return undefined
  }
}

export const writtenMetadata = (written: string): Record<string, Record<string, unknown>> => ({ visceral: { written } })

export const writtenOf = (metadata: unknown): string | undefined => {
  const written = record(record(metadata)["visceral"])["written"]
  return typeof written === "string" && written !== "" ? written : undefined
}

export const outcomeOf = (name: string, output: string, failed: boolean, seed: string, words: Visceral.Words = Visceral.DEFAULT_WORDS): string => {
  const longest = Math.max(2, ...[...output.matchAll(/`+/g)].map((run) => run[0].length))
  const fence = "`".repeat(longest + 1)
  const pick = Visceral.seededPick(seed)
  if (failed) return `${VisceralScan.write(name, [])} ${Visceral.wordOf(words.failed, pick)} ${output.trim()}`
  return output.trim() === ""
    ? `${VisceralScan.write(name, [])}${Visceral.render(Visceral.SUCCESS, pick, words)}`
    : `${VisceralScan.write(name, [])} Output:\n${fence}\n${output.replace(/\n$/, "")}\n${fence}`
}
