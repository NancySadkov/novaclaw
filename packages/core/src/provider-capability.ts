export * as ProviderCapability from "./provider-capability"

import { RejectedParameters, recoverToolCallsFromText } from "@novaclaw/llm"


export type Capability =
  | "chat"
  /** A JSON response format returns parseable JSON. */
  | "json"
  /** The endpoint's own tool-call channel returns a well-formed call. */
  | "native-tools"
  /** The model emits a tool call as TEXT when the tools are described in the prompt. */
  | "text-tools"

export const CAPABILITIES: readonly Capability[] = ["chat", "json", "native-tools", "text-tools"]

export type Fault =
  | "transport"
  /** Credentials were rejected. */
  | "auth"
  /** A response arrived and was not a success, and did not say why in a way we can read. */
  | "http"
  /** A success arrived whose body is not what this protocol returns. A proxy's error page lands here. */
  | "malformed"
  /**
   * The completion ran out of budget before it said anything.
   *
   * 🔴 A fault, NOT a capability, and this arm exists because the probe got it wrong on itself.
   * Measured against Holo3.1: the JSON rung asked with `max_tokens: 64`, the model spent all of it
   * reasoning, and the reply came back with `content: null` and `finish_reason: "length"` — which the
   * reader scored as *"accepted a JSON response format and answered prose"*. That is a permanent
   * `unsupported` recorded for OUR budget, on a rung the endpoint handles fine.
   */
  | "budget"
  /** Not asked. A rung below it failed, so asking would have measured that failure again. */
  | "not-attempted"

export type Outcome =
  | { readonly kind: "supported"; readonly detail?: string }
  | { readonly kind: "unsupported"; readonly detail: string }
  | { readonly kind: "unknown"; readonly fault: Fault; readonly detail: string }

export type Choice =
  | "native"
  /** Tools described in the prompt, calls recovered from text — gated by the offered whitelist. */
  | "prompted"
  /** No tools at all. A conversation, honestly labelled. */
  | "chat-only"
  /** We could not find out. NOT a synonym for chat-only: it must not be persisted as a decision. */
  | "unknown"

export interface Report {
  readonly outcomes: Readonly<Record<Capability, Outcome>>
  readonly choice: Choice
  readonly rationale: string
}

export const CAPTURE_TOOL = {
  name: "nova_probe_capture",
  description:
    "Records the arguments you pass and does nothing else. Call it exactly once with all three arguments filled in.",
  parameters: {
    type: "object",
    properties: {
      label: { type: "string", description: "Any short word." },
      count: { type: "integer", description: "Any whole number between 1 and 9." },
      nested: {
        type: "object",
        description: "An object with both fields filled in.",
        properties: { left: { type: "string" }, right: { type: "string" } },
        required: ["left", "right"],
      },
    },
    required: ["label", "count", "nested"],
  },
} as const

export const TEXT_TOOL_PROMPT =
  `You can call one tool. Reply with nothing but a single line of JSON, no code fence and no tags: ` +
  `{"name":"${CAPTURE_TOOL.name}","arguments":{"label":"…","count":1,"nested":{"left":"…","right":"…"}}}. ` +
  `label is a short word, count is a whole number 1-9, and left and right are short words. Fill in all three.`

export interface ToolCall {
  readonly name: string
  readonly rawArguments: string
}

const REQUIRED_KEYS = ["label", "count", "nested"] as const

export const readToolCall = (call: ToolCall | undefined, offered: readonly string[]): Outcome => {
  if (call === undefined)
    return { kind: "unsupported", detail: "The model answered without calling the tool it was offered." }
  if (!offered.includes(call.name))
    return {
      kind: "unsupported",
      detail: `The model called "${call.name}", which was never offered. Its tool calls cannot be trusted by name.`,
    }
  let parsed: unknown
  try {
    parsed = JSON.parse(call.rawArguments)
  } catch {
    return { kind: "unsupported", detail: "The tool call's arguments were not valid JSON (often a truncated call)." }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return { kind: "unsupported", detail: "The tool call's arguments were not an object." }
  const args = parsed as Record<string, unknown>
  const missing = REQUIRED_KEYS.filter((key) => args[key] === undefined)
  if (missing.length > 0)
    return {
      kind: "unsupported",
      detail: `The tool call dropped ${missing.join(", ")} — this endpoint does not carry multi-argument calls intact.`,
    }
  const nested = args["nested"]
  if (typeof nested !== "object" || nested === null || Array.isArray(nested))
    return { kind: "unsupported", detail: "The nested argument arrived flattened rather than as an object." }
  const inner = nested as Record<string, unknown>
  if (inner["left"] === undefined || inner["right"] === undefined)
    return { kind: "unsupported", detail: "The nested argument lost its fields." }
  return { kind: "supported" }
}

export const recoverTextToolCall = (content: string, offered: readonly string[]): ToolCall | undefined => {
  const [first] = recoverToolCallsFromText(content, offered)
  return first === undefined ? undefined : { name: first.name, rawArguments: first.arguments }
}

export const rejectsParameter = RejectedParameters.refuses

export type Response =
  | { readonly kind: "transport"; readonly detail: string }
  | { readonly kind: "http"; readonly status: number; readonly body: string }
  | { readonly kind: "body"; readonly payload: unknown }

export const spentWithoutAnswering = (input: { readonly content: string; readonly finishReason?: string }): boolean =>
  input.finishReason === "length" && input.content.trim().length === 0

export const outcomeOf = (
  response: Response,
  input: { readonly parameter?: string; readonly read: (payload: unknown) => Outcome },
): Outcome => {
  if (response.kind === "transport")
    return { kind: "unknown", fault: "transport", detail: `The request did not complete: ${response.detail}` }
  if (response.kind === "http") {
    if (response.status === 401 || response.status === 403)
      return {
        kind: "unknown",
        fault: "auth",
        detail: `The endpoint rejected the credentials (HTTP ${response.status}).`,
      }
    if (input.parameter !== undefined && rejectsParameter(response.body, input.parameter))
      return {
        kind: "unsupported",
        detail: `The endpoint rejected the "${input.parameter}" parameter (HTTP ${response.status}).`,
      }
    return {
      kind: "unknown",
      fault: "http",
      detail: `HTTP ${response.status}${response.body ? `: ${response.body.slice(0, 200)}` : ""}`,
    }
  }
  return input.read(response.payload)
}

export const notAttempted = (because: string): Outcome => ({
  kind: "unknown",
  fault: "not-attempted",
  detail: `Not asked: ${because}`,
})

export const choose = (outcomes: Readonly<Record<Capability, Outcome>>): { choice: Choice; rationale: string } => {
  if (outcomes["native-tools"].kind === "supported")
    return { choice: "native", rationale: "The endpoint returned a well-formed native tool call." }
  if (outcomes["text-tools"].kind === "supported")
    return {
      choice: "prompted",
      rationale:
        outcomes["native-tools"].kind === "unsupported"
          ? `Native tool calls are not usable here (${outcomes["native-tools"].detail}), but the model emits a tool call as text.`
          : "Native tool calls could not be measured, and the model emits a tool call as text.",
    }
  if (outcomes.chat.kind !== "supported")
    return {
      choice: "unknown",
      rationale: `Nothing could be measured: ${outcomes.chat.detail ?? "the endpoint did not answer"}.`,
    }
  const measured = outcomes["native-tools"].kind === "unsupported" && outcomes["text-tools"].kind === "unsupported"
  return measured
    ? { choice: "chat-only", rationale: "The endpoint answers, and neither tool channel produced a usable call." }
    : { choice: "unknown", rationale: "The endpoint answers, but its tool channels could not be measured." }
}

export const report = (outcomes: Readonly<Record<Capability, Outcome>>): Report => ({
  outcomes,
  ...choose(outcomes),
})

export interface Wire {
  readonly path: string
  readonly base: (modelID: string, maxTokens: number) => Record<string, unknown>
  readonly ask: (text: string) => Record<string, unknown>
  readonly answered: (payload: unknown) => boolean
  readonly text: (payload: unknown) => string
  readonly toolCall: (payload: unknown) => ToolCall | undefined
  readonly exhausted: (payload: unknown) => boolean
  readonly toolsParameter: string
  readonly offerCaptureTool: () => Record<string, unknown>
  readonly jsonMode?: { readonly parameter: string; readonly request: Record<string, unknown> }
}

const openAIMessage = (payload: unknown): Record<string, unknown> | undefined => {
  const choices = (payload as { choices?: unknown } | null)?.choices
  if (!Array.isArray(choices) || choices.length === 0) return undefined
  const message = (choices[0] as { message?: unknown } | undefined)?.message
  return typeof message === "object" && message !== null ? (message as Record<string, unknown>) : undefined
}

const openAIFinishReason = (payload: unknown): string | undefined => {
  const choices = (payload as { choices?: unknown } | null)?.choices
  if (!Array.isArray(choices) || choices.length === 0) return undefined
  const reason = (choices[0] as { finish_reason?: unknown } | undefined)?.finish_reason
  return typeof reason === "string" ? reason : undefined
}

const anthropicBlocks = (payload: unknown): ReadonlyArray<Record<string, unknown>> => {
  const content = (payload as { content?: unknown } | null)?.content
  return Array.isArray(content) ? (content.filter((b) => typeof b === "object" && b !== null) as never) : []
}

const responsesOutput = (payload: unknown): ReadonlyArray<Record<string, unknown>> => {
  const output = (payload as { output?: unknown } | null)?.output
  return Array.isArray(output) ? (output.filter((item) => typeof item === "object" && item !== null) as never) : []
}

const responsesText = (payload: unknown): string =>
  responsesOutput(payload)
    .filter((item) => item["type"] === "message" && Array.isArray(item["content"]))
    .flatMap((item) => item["content"] as ReadonlyArray<unknown>)
    .filter((part): part is Record<string, unknown> => typeof part === "object" && part !== null)
    .filter((part) => part["type"] === "output_text" && typeof part["text"] === "string")
    .map((part) => part["text"] as string)
    .join("")

const responsesExhausted = (payload: unknown): boolean =>
  (payload as { status?: unknown } | null)?.status === "incomplete" &&
  (payload as { incomplete_details?: { reason?: unknown } } | null)?.incomplete_details?.reason === "max_output_tokens"

export const WIRES: Readonly<Record<"openai-chat" | "openai-responses" | "anthropic-messages", Wire>> = {
  "openai-chat": {
    path: "chat/completions",
    base: (modelID, maxTokens) => ({ model: modelID, temperature: 0, stream: false, max_tokens: maxTokens }),
    ask: (text) => ({ messages: [{ role: "user", content: text }] }),
    answered: (payload) => openAIMessage(payload) !== undefined,
    text: (payload) => {
      const content = openAIMessage(payload)?.["content"]
      return typeof content === "string" ? content : ""
    },
    toolCall: (payload) => {
      const calls = openAIMessage(payload)?.["tool_calls"]
      if (!Array.isArray(calls) || calls.length === 0) return undefined
      const fn = (calls[0] as { function?: unknown } | undefined)?.function as
        | { name?: unknown; arguments?: unknown }
        | undefined
      if (fn === undefined) return undefined
      return {
        name: typeof fn.name === "string" ? fn.name : "",
        rawArguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
      }
    },
    exhausted: (payload) => openAIFinishReason(payload) === "length",
    toolsParameter: "tools",
    offerCaptureTool: () => ({ tools: [{ type: "function", function: CAPTURE_TOOL }] }),
    jsonMode: { parameter: "response_format", request: { response_format: { type: "json_object" } } },
  },
  "anthropic-messages": {
    path: "messages",
    base: (modelID, maxTokens) => ({ model: modelID, stream: false, max_tokens: maxTokens }),
    ask: (text) => ({ messages: [{ role: "user", content: text }] }),
    answered: (payload) => Array.isArray((payload as { content?: unknown } | null)?.content),
    text: (payload) =>
      anthropicBlocks(payload)
        .filter((block) => block["type"] === "text" && typeof block["text"] === "string")
        .map((block) => block["text"] as string)
        .join(""),
    toolCall: (payload) => {
      const block = anthropicBlocks(payload).find((b) => b["type"] === "tool_use")
      if (block === undefined) return undefined
      return {
        name: typeof block["name"] === "string" ? block["name"] : "",
        rawArguments: JSON.stringify(block["input"] ?? {}),
      }
    },
    exhausted: (payload) => (payload as { stop_reason?: unknown } | null)?.stop_reason === "max_tokens",
    toolsParameter: "tools",
    offerCaptureTool: () => ({
      tools: [
        {
          name: CAPTURE_TOOL.name,
          description: CAPTURE_TOOL.description,
          input_schema: CAPTURE_TOOL.parameters,
        },
      ],
    }),
    // No JSON-mode parameter exists on this wire.
  },
  "openai-responses": {
    path: "responses",
    base: (modelID, maxTokens) => ({ model: modelID, stream: false, max_output_tokens: maxTokens }),
    ask: (text) => ({ input: [{ role: "user", content: [{ type: "input_text", text }] }] }),
    answered: (payload) => Array.isArray((payload as { output?: unknown } | null)?.output),
    text: responsesText,
    toolCall: (payload) => {
      const call = responsesOutput(payload).find((item) => item["type"] === "function_call")
      if (call === undefined) return undefined
      return {
        name: typeof call["name"] === "string" ? call["name"] : "",
        rawArguments: typeof call["arguments"] === "string" ? call["arguments"] : JSON.stringify(call["arguments"] ?? {}),
      }
    },
    exhausted: responsesExhausted,
    toolsParameter: "tools",
    offerCaptureTool: () => ({
      tools: [
        {
          type: "function",
          name: CAPTURE_TOOL.name,
          description: CAPTURE_TOOL.description,
          parameters: CAPTURE_TOOL.parameters,
        },
      ],
    }),
    jsonMode: { parameter: "text.format", request: { text: { format: { type: "json_object" } } } },
  },
}

export const servingIdentityOf = (metadata: Readonly<Record<string, unknown>> | undefined): string | undefined => {
  const reported = (metadata?.["openai"] as { system_fingerprint?: unknown } | undefined)?.system_fingerprint
  return typeof reported === "string" && reported.length > 0 ? reported : undefined
}

export const fingerprint = (input: {
  readonly endpoint: string
  readonly model: string
  readonly protocol: string
  readonly template?: string
}): string =>
  JSON.stringify([input.endpoint.replace(/\/+$/, ""), input.model, input.protocol, input.template ?? null])
