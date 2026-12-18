import type { Example, Json, Message, ToolCall, ToolDefinition } from "./conversation"
import { located, type Path } from "./json-lines"

export interface Problem {
  readonly at: Path
  readonly error: string
}

export type Read = { readonly ok: true; readonly examples: Example[] } | ({ readonly ok: false } & Problem)

export type Checked<T> = { readonly ok: true; readonly value: T } | ({ readonly ok: false } & Problem)

const fail = (at: Path, error: string) => ({ ok: false as const, at, error })

const isObject = (raw: unknown): raw is Record<string, unknown> => raw !== null && typeof raw === "object" && !Array.isArray(raw)

const argumentsOf = (raw: unknown, at: Path, label: string): Checked<Record<string, Json>> => {
  if (raw === undefined) return { ok: true, value: {} }
  if (typeof raw === "string") {
    if (raw.trim() === "") return { ok: true, value: {} }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return fail(at, `${label}: its arguments are a string that is not JSON; give them as an object, e.g. {"query": "..."}`)
    }
    return isObject(parsed) ? { ok: true, value: parsed as Record<string, Json> } : fail(at, `${label}: its arguments are not a JSON object`)
  }
  return isObject(raw) ? { ok: true, value: raw as Record<string, Json> } : fail(at, `${label}: its arguments are not an object`)
}

const toolCallsOf = (raw: unknown, at: Path): Checked<ToolCall[] | undefined> => {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (!Array.isArray(raw)) return fail(at, "tool_calls is not a list")
  const calls: ToolCall[] = []
  for (const [index, call] of raw.entries()) {
    const here = [...at, index]
    const named = isObject(call) && isObject(call.function) ? call.function : isObject(call) ? call : undefined
    const name = typeof named?.name === "string" ? named.name.trim() : ""
    if (name === "") return fail(here, `tool call ${index + 1} has no function name`)
    const args = argumentsOf(named!.arguments, [...here, "function", "arguments"], `tool call ${index + 1} (${name})`)
    if (!args.ok) return args
    calls.push({ type: "function", function: { name, arguments: args.value } })
  }
  return { ok: true, value: calls.length === 0 ? undefined : calls }
}

export const toolsOf = (raw: unknown, at: Path = ["tools"]): Checked<ToolDefinition[] | undefined> => {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (!Array.isArray(raw)) return fail(at, "tools is not a list")
  const tools: ToolDefinition[] = []
  for (const [index, tool] of raw.entries()) {
    const named = isObject(tool) && isObject(tool.function) ? tool.function : isObject(tool) ? tool : undefined
    const name = typeof named?.name === "string" ? named.name.trim() : ""
    if (name === "") return fail([...at, index], `tool ${index + 1} in tools has no name`)
    const parameters = named!.parameters ?? { type: "object", properties: {} }
    if (!isObject(parameters)) return fail([...at, index], `tool ${name}: parameters is not a JSON schema object`)
    const description = typeof named!.description === "string" && named!.description.trim() !== "" ? named!.description : undefined
    tools.push({
      type: "function",
      function: { name, ...(description === undefined ? {} : { description }), parameters: parameters as Record<string, Json> },
    })
  }
  return { ok: true, value: tools.length === 0 ? undefined : tools }
}

const ROLES = new Set(["user", "assistant", "tool"])

const systemOf = (raw: Record<string, unknown>, shared: string | undefined): Checked<string | undefined> => {
  const own = raw.system_prompt
  if (own === undefined || own === true) return { ok: true, value: shared }
  if (own === false) return { ok: true, value: undefined }
  if (typeof own === "string") return { ok: true, value: own.trim() === "" ? undefined : own }
  return fail(
    ["system_prompt"],
    "system_prompt is true to train this conversation with the genome's system prompt, false to train it without one, or the text of its own",
  )
}

const exampleRead = (raw: unknown, shared: readonly ToolDefinition[] | undefined, sharedSystem: string | undefined): Checked<Example> => {
  if (!isObject(raw)) return fail([], "this conversation is not an object with a messages list")
  if (!Array.isArray(raw.messages)) return fail([], "this conversation has no messages list")
  const own = toolsOf(raw.tools)
  if (!own.ok) return own
  const system = systemOf(raw, sharedSystem)
  if (!system.ok) return system
  const messages: Message[] = []
  const callers: Path[] = []
  for (const [index, message] of (raw.messages as unknown[]).entries()) {
    const here: Path = ["messages", index]
    const label = `message ${index + 1}`
    if (!isObject(message)) return fail(here, `${label} is not an object`)
    if (typeof message.role !== "string" || !ROLES.has(message.role))
      return fail(
        [...here, "role"],
        message.role === "system"
          ? `${label} is a system message; give the system prompt as system_prompt next to messages, or once for the whole file`
          : `${label} has role ${JSON.stringify(message.role ?? null)}; only user, assistant and tool messages are trained`,
      )
    const calls = message.role === "assistant" ? toolCallsOf(message.tool_calls, [...here, "tool_calls"]) : ({ ok: true, value: undefined } as const)
    if (!calls.ok) return { ...calls, error: `${label}: ${calls.error}` }
    const content = typeof message.content === "string" ? message.content : (message.content ?? null) === null && calls.value !== undefined ? "" : undefined
    if (content === undefined) return fail([...here, "content"], `${label} has no text content`)
    if (message.role !== "assistant") {
      messages.push({ role: message.role as "user" | "tool", content })
      continue
    }
    if (message.learn !== false) for (const index of (calls.value ?? []).keys()) callers.push([...here, "tool_calls", index])
    messages.push({
      role: "assistant",
      content,
      ...(typeof message.reasoning_content === "string" && message.reasoning_content.trim() !== "" ? { reasoning_content: message.reasoning_content } : {}),
      ...(calls.value === undefined ? {} : { tool_calls: calls.value }),
      ...(message.learn === false ? { learn: false as const } : {}),
    })
  }
  if (!messages.some((message) => message.role === "assistant" && message.learn !== false))
    return fail(["messages"], "this conversation has no assistant answer to learn from")
  const called = messages.flatMap((message) => (message.learn === false ? [] : (message.tool_calls ?? []).map((call) => call.function.name)))
  const tools = own.value ?? (called.length === 0 ? undefined : shared)
  if (called.length > 0 && tools === undefined)
    return fail(callers[0]!, `it calls ${called[0]}, but no tools list defines it; add the tool's definition under tools`)
  if (tools !== undefined) {
    const defined = new Set(tools.map((tool) => tool.function.name))
    const missing = called.findIndex((name) => !defined.has(name))
    if (missing !== -1) return fail(callers[missing]!, `it calls ${called[missing]}, which its tools list does not define`)
  }
  return { ok: true, value: { ...(system.value === undefined ? {} : { system: system.value }), messages, ...(tools === undefined ? {} : { tools }) } }
}

export const readExamples = (raw: readonly unknown[], shared?: readonly ToolDefinition[], sharedSystem?: string): Read => {
  const examples: Example[] = []
  for (const [index, item] of raw.entries()) {
    const read = exampleRead(item, shared, sharedSystem)
    if (!read.ok) return { ok: false, at: [index, ...read.at], error: `conversation ${index + 1}: ${read.error}` }
    examples.push(read.value)
  }
  return { ok: true, examples }
}

export const readLines = (text: string): Read => {
  const examples: Example[] = []
  for (const [index, line] of text.split("\n").entries()) {
    if (line.trim() === "") continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      const broken = located(`${"\n".repeat(index)}${line}`)
      return { ok: false, at: [index], error: broken.ok ? `line ${index + 1} is not valid JSON` : `line ${index + 1} is not valid JSON: ${broken.error}` }
    }
    const read = exampleRead(parsed, undefined, undefined)
    if (!read.ok) return { ok: false, at: [index], error: `line ${index + 1}: ${read.error}` }
    examples.push(read.value)
  }
  return { ok: true, examples }
}
