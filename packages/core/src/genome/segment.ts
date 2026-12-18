import type { Example, Json, Message, ToolCall, ToolDefinition } from "./conversation"
import { toolsOf, type Checked } from "./read"
import type { Path } from "./json-lines"

export type Segment = readonly string[]

export const FLAGS = ["system_prompt", "literal", "nolearn"] as const
export type Flag = (typeof FLAGS)[number]

export const TURN_TAGS = ["mate", "reason", "you", "call", "tool"] as const
export const META_TAGS = ["system", "note", "by", "when", "tooldef", "stat"] as const
export const TAGS = [...TURN_TAGS, ...META_TAGS] as const
export type Tag = (typeof TAGS)[number]

export const TEXT_TAGS: ReadonlySet<Tag> = new Set(["system", "mate", "reason", "you", "tool"])

export const PROVENANCES = ["human", "model"] as const
export type Provenance = (typeof PROVENANCES)[number]

export const GRAMMAR =
  'a segment is a list of strings: "system_prompt" (train with the genome\'s system prompt), "system:<own system prompt>", ' +
  '"mate:<what my mate says>", "reason:<my thinking before the next you>", "you:<what I answer>", "call:<tool> {json arguments}", ' +
  '"tool:<what the tool returned>", "nolearn" (the next answer is context, not learned), "note:<comment, never trained>", ' +
  '"by:human" or "by:model", "literal" (no variables), "when:<condition>", "tooldef:{json tool definition}", ' +
  '"stat:{json statistics measured for the element before it, never trained}"'

export type Element = { readonly tag: Tag; readonly text: string } | { readonly flag: Flag }

const isFlag = (raw: string): raw is Flag => (FLAGS as readonly string[]).includes(raw)
const isTag = (raw: string): raw is Tag => (TAGS as readonly string[]).includes(raw)

export const elementOf = (raw: string): Element | undefined => {
  if (isFlag(raw)) return { flag: raw }
  const colon = raw.indexOf(":")
  if (colon === -1) return undefined
  const tag = raw.slice(0, colon)
  return isTag(tag) ? { tag, text: raw.slice(colon + 1) } : undefined
}

export const tagged = (tag: Tag, text: string): string => `${tag}:${text}`

export const statOf = (raw: string): Record<string, Json> | undefined => {
  if (!raw.startsWith("stat:")) return undefined
  try {
    const parsed: unknown = JSON.parse(raw.slice("stat:".length))
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, Json>) : undefined
  } catch {
    return undefined
  }
}

export const hasFlag = (segment: Segment, flag: Flag): boolean => segment.includes(flag)

export const valueOf = (segment: Segment, tag: Tag): string | undefined => {
  const prefix = `${tag}:`
  const found = segment.find((raw) => raw.startsWith(prefix))
  return found === undefined ? undefined : found.slice(prefix.length)
}

export const provenanceOf = (segment: Segment): Provenance => (valueOf(segment, "by") === "model" ? "model" : "human")

export const turnsOf = (segment: Segment): Segment =>
  segment.filter((raw) => {
    const element = elementOf(raw)
    return element !== undefined && ("flag" in element ? element.flag === "nolearn" : (TURN_TAGS as readonly string[]).includes(element.tag))
  })

export const firstMateOf = (segment: Segment): string | undefined => valueOf(segment, "mate")

const SINGLE: readonly (Tag | Flag)[] = ["system", "system_prompt", "by", "when", "literal"]

export const problemOf = (raw: unknown): { readonly at?: number; readonly error: string } | undefined => {
  if (!Array.isArray(raw)) return { error: `is not a list of strings; ${GRAMMAR}` }
  const seen = new Set<Tag | Flag>()
  for (const [index, item] of raw.entries()) {
    const label = `element ${index + 1}`
    if (typeof item !== "string") return { at: index, error: `${label} is not a string; ${GRAMMAR}` }
    const element = elementOf(item)
    if (element === undefined)
      return { at: index, error: `${label} ${JSON.stringify(item.length > 40 ? `${item.slice(0, 40)}…` : item)} has no known tag; ${GRAMMAR}` }
    const kind = "flag" in element ? element.flag : element.tag
    if (SINGLE.includes(kind) && seen.has(kind)) return { at: index, error: `${label}: a segment has one ${kind} at most` }
    seen.add(kind)
    if ("tag" in element && element.tag === "by" && !(PROVENANCES as readonly string[]).includes(element.text))
      return { at: index, error: `${label}: by is by:human or by:model, who wrote the segment` }
    if ("tag" in element && element.tag === "stat" && statOf(item) === undefined)
      return { at: index, error: `${label}: a stat is one JSON object of statistics, like {"tokens": 12, "surprisal": 9.5}` }
  }
  if (seen.has("system") && seen.has("system_prompt"))
    return { error: 'a segment trains either with the genome\'s system prompt ("system_prompt") or with its own ("system:..."), not both' }
  return undefined
}

const fail = (at: Path, error: string) => ({ ok: false as const, at, error })

const isObject = (raw: unknown): raw is Record<string, unknown> => raw !== null && typeof raw === "object" && !Array.isArray(raw)

export const callOf = (text: string): { readonly ok: true; readonly call: ToolCall } | { readonly ok: false; readonly error: string } => {
  const trimmed = text.trim()
  const space = trimmed.search(/\s/)
  const name = space === -1 ? trimmed : trimmed.slice(0, space)
  const rest = space === -1 ? "" : trimmed.slice(space).trim()
  if (name === "") return { ok: false, error: 'a call names its tool, like call:websearch {"query": "news"}' }
  if (rest === "") return { ok: true, call: { type: "function", function: { name, arguments: {} } } }
  let parsed: unknown
  try {
    parsed = JSON.parse(rest)
  } catch {
    return { ok: false, error: `call:${name}: its arguments after the name are not JSON; write them as an object, like {"query": "news"}` }
  }
  return isObject(parsed)
    ? { ok: true, call: { type: "function", function: { name, arguments: parsed as Record<string, Json> } } }
    : { ok: false, error: `call:${name}: its arguments are not a JSON object` }
}

export const callText = (call: ToolCall): string =>
  Object.keys(call.function.arguments).length === 0 ? call.function.name : `${call.function.name} ${JSON.stringify(call.function.arguments)}`

const ownToolsOf = (segment: Segment): Checked<ToolDefinition[] | undefined> => {
  const raw: unknown[] = []
  const positions: number[] = []
  for (const [index, item] of segment.entries()) {
    const element = elementOf(item)
    if (element === undefined || "flag" in element || element.tag !== "tooldef") continue
    positions.push(index)
    try {
      raw.push(JSON.parse(element.text))
    } catch {
      return fail([index], `element ${index + 1}: a tooldef is one tool definition as JSON, like {"name": "websearch", "parameters": {...}}`)
    }
  }
  if (raw.length === 0) return { ok: true, value: undefined }
  const read = toolsOf(raw, [])
  if (!read.ok) return { ...read, at: [positions[Number(read.at[0]) || 0] ?? 0] }
  return read
}

const systemOf = (segment: Segment, shared: string | undefined): string | undefined => {
  if (hasFlag(segment, "system_prompt")) return shared
  const own = valueOf(segment, "system")
  return own === undefined || own.trim() === "" ? undefined : own
}

export const exampleOf = (segment: Segment, shared: readonly ToolDefinition[] | undefined, sharedSystem: string | undefined): Checked<Example> => {
  const invalid = problemOf(segment)
  if (invalid !== undefined) return fail(invalid.at === undefined ? [] : [invalid.at], invalid.error)
  const own = ownToolsOf(segment)
  if (!own.ok) return own
  type Building = { content: string; reasoning_content?: string; tool_calls?: ToolCall[]; learn?: false }
  const messages: (Message | Building)[] = []
  const callers: Path[] = []
  let pendingReason: { readonly text: string; readonly at: number } | undefined
  let pendingNolearn: number | undefined
  let open: Building | undefined
  const dangling = () =>
    pendingReason !== undefined
      ? fail([pendingReason.at], `element ${pendingReason.at + 1}: a reason comes right before the you: or call: it thinks toward`)
      : pendingNolearn !== undefined
        ? fail([pendingNolearn], `element ${pendingNolearn + 1}: nolearn comes right before the you: or call: it keeps from being learned`)
        : undefined
  const started = (content: string): Building => {
    const message: Building = {
      content,
      ...(pendingReason !== undefined && pendingReason.text.trim() !== "" ? { reasoning_content: pendingReason.text } : {}),
      ...(pendingNolearn !== undefined ? { learn: false as const } : {}),
    }
    pendingReason = undefined
    pendingNolearn = undefined
    messages.push(message)
    return message
  }
  for (const [index, raw] of segment.entries()) {
    const element = elementOf(raw)!
    if ("flag" in element) {
      if (element.flag !== "nolearn") continue
      if (pendingNolearn !== undefined) return fail([index], `element ${index + 1}: nolearn twice before one answer`)
      pendingNolearn = index
      open = undefined
      continue
    }
    switch (element.tag) {
      case "mate":
      case "tool": {
        const stuck = dangling()
        if (stuck !== undefined) return stuck
        messages.push({ role: element.tag === "mate" ? "user" : "tool", content: element.text })
        open = undefined
        break
      }
      case "reason":
        if (pendingReason !== undefined) return fail([index], `element ${index + 1}: two reasons before one answer; join them`)
        pendingReason = { text: element.text, at: index }
        open = undefined
        break
      case "you":
        open = started(element.text)
        break
      case "call": {
        const call = callOf(element.text)
        if (!call.ok) return fail([index], `element ${index + 1}: ${call.error}`)
        const target = open !== undefined && pendingReason === undefined && pendingNolearn === undefined ? open : started("")
        target.tool_calls = [...(target.tool_calls ?? []), call.call]
        if (target.learn !== false) callers.push([index])
        open = target
        break
      }
    }
  }
  const stuck = dangling()
  if (stuck !== undefined) return stuck
  const built: Message[] = messages.map((message) =>
    "role" in message ? (message as Message) : ({ role: "assistant", ...message } as Message),
  )
  if (!built.some((message) => message.role === "assistant" && message.learn !== false))
    return fail([], "this segment has no you: answer to learn from")
  const called = built.flatMap((message) => (message.learn === false ? [] : (message.tool_calls ?? []).map((call) => call.function.name)))
  const tools = own.value ?? (called.length === 0 ? undefined : shared)
  if (called.length > 0 && tools === undefined)
    return fail(callers[0]!, `it calls ${called[0]}, but no tools list defines it; add the tool's definition to the genome's tools, or a tooldef: to this segment`)
  if (tools !== undefined) {
    const defined = new Set(tools.map((tool) => tool.function.name))
    const missing = called.findIndex((name) => !defined.has(name))
    if (missing !== -1) return fail(callers[missing]!, `it calls ${called[missing]}, which its tools do not define`)
  }
  const system = systemOf(segment, sharedSystem)
  return { ok: true, value: { ...(system === undefined ? {} : { system }), messages: built, ...(tools === undefined ? {} : { tools }) } }
}

export const examplesOf = (
  segments: readonly Segment[],
  shared?: readonly ToolDefinition[],
  sharedSystem?: string,
): { readonly ok: true; readonly examples: Example[] } | { readonly ok: false; readonly at: Path; readonly error: string } => {
  const examples: Example[] = []
  for (const [index, segment] of segments.entries()) {
    const read = exampleOf(segment, shared, sharedSystem)
    if (!read.ok) return { ok: false, at: [index, ...read.at], error: `segment ${index + 1}: ${read.error}` }
    examples.push(read.value)
  }
  return { ok: true, examples }
}

export interface Meta {
  readonly sharedSystem?: boolean
  readonly system?: string
  readonly note?: string
  readonly by?: Provenance
  readonly literal?: boolean
  readonly when?: string
  readonly tools?: readonly ToolDefinition[]
}

const messageElements = (message: Message, previous: string | undefined): string[] => {
  if (message.role === "user") return [tagged("mate", message.content)]
  if (message.role === "tool") return [tagged("tool", message.content)]
  const calls = message.tool_calls ?? []
  const lead = [...(message.learn === false ? ["nolearn"] : []), ...(message.reasoning_content === undefined ? [] : [tagged("reason", message.reasoning_content)])]
  const joins = lead.length === 0 && previous !== undefined && (previous.startsWith("you:") || previous.startsWith("call:"))
  const answer = message.content !== "" || calls.length === 0 || joins ? [tagged("you", message.content)] : []
  return [...lead, ...answer, ...calls.map((call) => tagged("call", callText(call)))]
}

export const segmentOf = (messages: readonly Message[], meta: Meta = {}): Segment => {
  const head = [
    ...(meta.note === undefined ? [] : [tagged("note", meta.note)]),
    ...(meta.by === undefined || meta.by === "human" ? [] : [tagged("by", meta.by)]),
    ...(meta.literal === true ? ["literal"] : []),
    ...(meta.when === undefined ? [] : [tagged("when", meta.when)]),
    ...(meta.sharedSystem === true ? ["system_prompt"] : meta.system === undefined ? [] : [tagged("system", meta.system)]),
    ...(meta.tools ?? []).map((tool) => tagged("tooldef", JSON.stringify(tool))),
  ]
  const body: string[] = []
  for (const message of messages) body.push(...messageElements(message, body.at(-1)))
  return [...head, ...body]
}
