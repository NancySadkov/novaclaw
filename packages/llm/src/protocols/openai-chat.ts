import { Effect, Schema } from "effect"
import { Route } from "../route/client"
import { Auth } from "../route/auth"
import { Endpoint } from "../route/endpoint"
import { HttpTransport } from "../route/transport"
import { Protocol } from "../route/protocol"
import {
  LLMEvent,
  Usage,
  type FinishReason,
  type JsonSchema,
  type LLMRequest,
  type MediaPart,
  type ReasoningPart,
  type TextPart,
  type ToolCallPart,
  type ToolDefinition,
  type ToolContent,
} from "../schema"
import { isRecord, JsonObject, optionalArray, optionalNull, ProviderShared, stripSpecialTokens } from "./shared"
import { TokenScores } from "./utils/token-scores"
import { OpenAIOptions } from "./utils/openai-options"
import { Halt } from "./utils/halt"
import { Lifecycle } from "./utils/lifecycle"
import { ToolSchemaProjection } from "./utils/tool-schema"
import { ToolStream } from "./utils/tool-stream"
import { PromptedTools } from "./utils/prompted-tools"
import { recoverToolCallsFromText, resolveToolName } from "./utils/tool-recovery"
import { truncatedArgsInput } from "./utils/truncated-args"

const ADAPTER = "openai-chat"
const IMAGE_MIMES = new Set<string>(ProviderShared.IMAGE_MIMES)
export const DEFAULT_BASE_URL = "https://api.openai.com/v1"
export const PATH = "/chat/completions"

const OpenAIChatFunction = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  parameters: JsonObject,
})

const OpenAIChatTool = Schema.Struct({
  type: Schema.tag("function"),
  function: OpenAIChatFunction,
})
type OpenAIChatTool = Schema.Schema.Type<typeof OpenAIChatTool>

const OpenAIChatAssistantToolCall = Schema.Struct({
  id: Schema.String,
  type: Schema.tag("function"),
  function: Schema.Struct({
    name: Schema.String,
    arguments: Schema.String,
  }),
})
type OpenAIChatAssistantToolCall = Schema.Schema.Type<typeof OpenAIChatAssistantToolCall>

const OpenAIChatUserContent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("image_url"),
    image_url: Schema.Struct({ url: Schema.String }),
  }),
])

const OpenAIChatMessage = Schema.Union([
  Schema.Struct({ role: Schema.Literal("system"), content: Schema.String }),
  Schema.Struct({
    role: Schema.Literal("user"),
    name: Schema.optional(Schema.String),
    content: Schema.Union([Schema.String, Schema.Array(OpenAIChatUserContent)]),
  }),
  Schema.Struct({
    role: Schema.Literal("assistant"),
    name: Schema.optional(Schema.String),
    content: Schema.NullOr(Schema.String),
    tool_calls: optionalArray(OpenAIChatAssistantToolCall),
    reasoning_content: Schema.optional(Schema.String),
    reasoning: Schema.optional(Schema.String),
  }),
  Schema.Struct({ role: Schema.Literal("tool"), tool_call_id: Schema.String, content: Schema.String }),
]).pipe(Schema.toTaggedUnion("role"))
type OpenAIChatMessage = Schema.Schema.Type<typeof OpenAIChatMessage>

const OpenAIChatToolChoice = Schema.Union([
  Schema.Literals(["auto", "none", "required"]),
  Schema.Struct({
    type: Schema.tag("function"),
    function: Schema.Struct({ name: Schema.String }),
  }),
])

const OpenAIChatResponseFormat = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text") }),
  Schema.Struct({
    type: Schema.Literal("json_schema"),
    json_schema: Schema.Struct({ name: Schema.String, schema: JsonObject }),
  }),
])

export const bodyFields = {
  model: Schema.String,
  messages: Schema.Array(OpenAIChatMessage),
  tools: optionalArray(OpenAIChatTool),
  tool_choice: Schema.optional(OpenAIChatToolChoice),
  response_format: Schema.optional(OpenAIChatResponseFormat),
  stream: Schema.Literal(true),
  stream_options: Schema.optional(Schema.Struct({ include_usage: Schema.Boolean })),
  store: Schema.optional(Schema.Boolean),
  prompt_cache_key: Schema.optional(Schema.String),
  reasoning_effort: Schema.optional(OpenAIOptions.OpenAIReasoningEffort),
  max_tokens: Schema.optional(Schema.Number),
  temperature: Schema.optional(Schema.Number),
  top_p: Schema.optional(Schema.Number),
  top_k: Schema.optional(Schema.Number),
  frequency_penalty: Schema.optional(Schema.Number),
  presence_penalty: Schema.optional(Schema.Number),
  seed: Schema.optional(Schema.Number),
  stop: optionalArray(Schema.String),
}
const OpenAIChatBody = Schema.Struct(bodyFields)
export type OpenAIChatBody = Schema.Schema.Type<typeof OpenAIChatBody>

const OpenAIChatUsage = Schema.Struct({
  prompt_tokens: Schema.optional(Schema.Number),
  completion_tokens: Schema.optional(Schema.Number),
  total_tokens: Schema.optional(Schema.Number),
  prompt_tokens_details: optionalNull(
    Schema.Struct({
      cached_tokens: Schema.optional(Schema.Number),
    }),
  ),
  completion_tokens_details: optionalNull(
    Schema.Struct({
      reasoning_tokens: Schema.optional(Schema.Number),
    }),
  ),
})

const OpenAIChatToolCallDeltaFunction = Schema.Struct({
  name: optionalNull(Schema.String),
  arguments: optionalNull(Schema.String),
})

const OpenAIChatToolCallDelta = Schema.Struct({
  index: Schema.Number,
  id: optionalNull(Schema.String),
  function: optionalNull(OpenAIChatToolCallDeltaFunction),
})
type OpenAIChatToolCallDelta = Schema.Schema.Type<typeof OpenAIChatToolCallDelta>

const OpenAIChatDelta = Schema.Struct({
  content: optionalNull(Schema.String),
  reasoning_content: optionalNull(Schema.String),
  reasoning: optionalNull(Schema.String),
  tool_calls: optionalNull(Schema.Array(OpenAIChatToolCallDelta)),
})

const OpenAIChatTokenScore = Schema.Struct({
  token: Schema.String,
  logprob: Schema.Number,
  genes: optionalNull(Schema.Array(Schema.Tuple([Schema.String, Schema.Number]))),
})

const OpenAIChatChoice = Schema.Struct({
  delta: optionalNull(OpenAIChatDelta),
  logprobs: optionalNull(Schema.Struct({ content: optionalNull(Schema.Array(OpenAIChatTokenScore)) })),
  finish_reason: optionalNull(Schema.String),
})

const OpenAIChatEvent = Schema.Struct({
  choices: Schema.Array(OpenAIChatChoice),
  usage: optionalNull(OpenAIChatUsage),
  system_fingerprint: optionalNull(Schema.String),
  context_logprobs: optionalNull(Schema.Struct({ token: Schema.Array(Schema.String), logprob: Schema.Array(Schema.Number) })),
})
type OpenAIChatEvent = Schema.Schema.Type<typeof OpenAIChatEvent>
type OpenAIChatRequestMessage = LLMRequest["messages"][number]

export interface ParserState {
  readonly tools: ToolStream.State<number>
  readonly toolCallEvents: ReadonlyArray<LLMEvent>
  readonly usage?: Usage
  readonly finishReason?: FinishReason
  readonly servedBy?: string
  readonly lifecycle: Lifecycle.State
  readonly allowedToolNames: ReadonlyArray<string>
  readonly content: string
  readonly reasoning: string
  readonly reasoningSegment: number
  readonly strayTokens?: TokenScores.Scores
  readonly contextTokens?: TokenScores.Scores
}

const invalid = ProviderShared.invalidRequest

const lowerTool = (tool: ToolDefinition, inputSchema: JsonSchema): OpenAIChatTool => ({
  type: "function",
  function: {
    name: tool.name,
    description: tool.description,
    parameters: ToolSchemaProjection.openAI(inputSchema),
  },
})

const lowerToolChoice = (toolChoice: NonNullable<LLMRequest["toolChoice"]>) =>
  ProviderShared.matchToolChoice("OpenAI Chat", toolChoice, {
    auto: () => "auto" as const,
    none: () => "none" as const,
    required: () => "required" as const,
    tool: (name) => ({ type: "function" as const, function: { name } }),
  })

const RESPONSE_FORMAT_NAME = "novaclaw_response"

const lowerResponseFormat = Effect.fn("OpenAIChat.lowerResponseFormat")(function* (
  format: NonNullable<LLMRequest["responseFormat"]>,
) {
  if (format.type === "text") return { type: "text" as const }
  if (format.type === "json")
    return {
      type: "json_schema" as const,
      json_schema: { name: RESPONSE_FORMAT_NAME, schema: format.schema },
    }
  const unexpressible = (format as { readonly type: string }).type
  return yield* invalid(
    `OpenAI Chat cannot express responseFormat \`${unexpressible}\` as response_format — force the call with toolChoice instead (LLM.generateObject already does)`,
  )
})

const lowerToolCall = (part: ToolCallPart): OpenAIChatAssistantToolCall => ({
  id: part.id,
  type: "function",
  function: {
    name: part.name,
    arguments: ProviderShared.encodeJson(part.input),
  },
})

const lowerMedia = Effect.fn("OpenAIChat.lowerMedia")(function* (part: MediaPart) {
  const media = yield* ProviderShared.validateMedia("OpenAI Chat", part, IMAGE_MIMES)
  return { type: "image_url" as const, image_url: { url: media.dataUrl } }
})

export type ReasoningField = "reasoning_content" | "reasoning"

export const reasoningFieldMetadata = (field: ReasoningField) => ({ openaiCompatible: { reasoningField: field } })

const recordedReasoningField = (parts: readonly ReasoningPart[], native: unknown): ReasoningField => {
  for (const part of parts) {
    const field = part.providerMetadata?.["openaiCompatible"]?.["reasoningField"]
    if (field === "reasoning" || field === "reasoning_content") return field
  }
  if (isRecord(native) && typeof native.reasoning_content !== "string" && typeof native.reasoning === "string")
    return "reasoning"
  return "reasoning_content"
}

const openAICompatibleReasoningContent = (native: unknown) => {
  if (!isRecord(native)) return undefined
  if (typeof native.reasoning_content === "string") return native.reasoning_content
  if (typeof native.reasoning === "string") return native.reasoning
  return undefined
}

const SPEAKER_NAME_MAX = 64

export const speakerName = (name: string | undefined): string | undefined => {
  const wire = (name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, SPEAKER_NAME_MAX)
  return wire === "" ? undefined : wire
}

const named = (message: OpenAIChatRequestMessage): { readonly name?: string } => {
  const wire = speakerName(message.name)
  return wire === undefined ? {} : { name: wire }
}

const lowerUserMessage = Effect.fn("OpenAIChat.lowerUserMessage")(function* (message: OpenAIChatRequestMessage) {
  const content: Array<Schema.Schema.Type<typeof OpenAIChatUserContent>> = []
  for (const part of message.content) {
    if (part.type === "text") {
      content.push({ type: "text", text: part.text })
      continue
    }
    if (part.type === "media") {
      content.push(yield* lowerMedia(part))
      continue
    }
    return yield* ProviderShared.unsupportedContent("OpenAI Chat", "user", ["text", "media"])
  }
  if (content.every((part) => part.type === "text"))
    return { role: "user" as const, ...named(message), content: content.map((part) => part.text).join("") }
  return { role: "user" as const, ...named(message), content }
})

const lowerAssistantMessage = Effect.fn("OpenAIChat.lowerAssistantMessage")(function* (
  message: OpenAIChatRequestMessage,
  reasoningContentRequired: boolean,
) {
  const content: TextPart[] = []
  const reasoning: ReasoningPart[] = []
  const toolCalls: OpenAIChatAssistantToolCall[] = []
  for (const part of message.content) {
    if (!ProviderShared.supportsContent(part, ["text", "reasoning", "tool-call"]))
      return yield* ProviderShared.unsupportedContent("OpenAI Chat", "assistant", ["text", "reasoning", "tool-call"])
    if (part.type === "text") {
      content.push(part)
      continue
    }
    if (part.type === "reasoning") {
      reasoning.push(part)
      continue
    }
    if (part.type === "tool-call") {
      toolCalls.push(lowerToolCall(part))
      continue
    }
  }
  if (content.length === 0 && toolCalls.length === 0) return []
  const replayedReasoning =
    reasoning.length > 0
      ? reasoning.map((part) => part.text).join("")
      : (openAICompatibleReasoningContent(message.native?.openaiCompatible) ??
        (reasoningContentRequired ? "" : undefined))
  return [
    {
      role: "assistant" as const,
      ...named(message),
      content: content.length === 0 ? null : ProviderShared.joinText(content),
      tool_calls: toolCalls.length === 0 ? undefined : toolCalls,
      ...(replayedReasoning === undefined
        ? {}
        : { [recordedReasoningField(reasoning, message.native?.openaiCompatible)]: replayedReasoning }),
    },
  ]
})

const lowerToolMessages = Effect.fn("OpenAIChat.lowerToolMessages")(function* (message: OpenAIChatRequestMessage) {
  const messages: OpenAIChatMessage[] = []
  const images: Array<Schema.Schema.Type<typeof OpenAIChatUserContent>> = []
  for (const part of message.content) {
    if (!ProviderShared.supportsContent(part, ["tool-result"]))
      return yield* ProviderShared.unsupportedContent("OpenAI Chat", "tool", ["tool-result"])
    if (part.result.type !== "content") {
      messages.push({ role: "tool", tool_call_id: part.id, content: ProviderShared.toolResultText(part) })
      continue
    }
    const content: ReadonlyArray<ToolContent> = part.result.value
    const text = content.filter((item) => item.type === "text").map((item) => item.text)
    messages.push({ role: "tool", tool_call_id: part.id, content: text.join("\n") })
    const files = content.filter((item) => item.type === "file")
    images.push(
      ...(yield* Effect.forEach(files, (item) =>
        lowerMedia({ type: "media", mediaType: item.mime, data: item.uri, filename: item.name }),
      )),
    )
  }
  return { messages, images }
})

const lowerMessage = Effect.fn("OpenAIChat.lowerMessage")(function* (
  message: OpenAIChatRequestMessage,
  reasoningContentRequired: boolean,
) {
  if (message.role === "user") return [yield* lowerUserMessage(message)]
  if (message.role === "assistant") return yield* lowerAssistantMessage(message, reasoningContentRequired)
  return (yield* lowerToolMessages(message)).messages
})

const missingUserQuery =
  "[Automated NovaClaw check — not a message from your user.] Handle the pending NovaClaw operation in the following conversation."

const lowerMessages = Effect.fn("OpenAIChat.lowerMessages")(function* (request: LLMRequest) {
  const toolsSection = PromptedTools.isPrompted(request) ? PromptedTools.promptedToolsSection(request.tools) : undefined
  const systemText = [ProviderShared.joinText(request.system), toolsSection].filter(Boolean).join("\n\n")
  const system: OpenAIChatMessage[] = systemText.length === 0 ? [] : [{ role: "system", content: systemText }]
  const messages = [...system]
  const reasoningContentRequired =
    request.model.compatibility?.reasoningContent === "required" &&
    !PromptedTools.isPrompted(request) &&
    request.tools.length > 0
  const pendingImages: Array<Schema.Schema.Type<typeof OpenAIChatUserContent>> = []
  const flushImages = () => {
    if (pendingImages.length === 0) return
    messages.push({ role: "user", content: pendingImages.splice(0) })
  }
  for (const message of request.messages) {
    if (message.role === "system") {
      const part = yield* ProviderShared.wrappedSystemUpdate("OpenAI Chat", message)
      if (pendingImages.length > 0) {
        messages.push({ role: "user", content: [...pendingImages.splice(0), { type: "text", text: part.text }] })
        continue
      }
      const previous = messages.at(-1)
      if (previous?.role === "user" && typeof previous.content === "string")
        messages[messages.length - 1] = { ...previous, content: `${previous.content}\n${part.text}` }
      else if (previous?.role === "user" && Array.isArray(previous.content))
        messages[messages.length - 1] = {
          ...previous,
          content: [...previous.content, { type: "text", text: part.text }],
        }
      else messages.push({ role: "user", content: part.text })
      continue
    }
    if (message.role === "tool") {
      const lowered = yield* lowerToolMessages(message)
      messages.push(...lowered.messages)
      pendingImages.push(...lowered.images)
      continue
    }
    flushImages()
    messages.push(...(yield* lowerMessage(message, reasoningContentRequired)))
  }
  flushImages()
  if (!messages.some((message) => message.role === "user")) {
    const conversationStart = messages.findIndex((message) => message.role !== "system")
    messages.splice(conversationStart < 0 ? messages.length : conversationStart, 0, {
      role: "user",
      content: missingUserQuery,
    })
  }
  return messages
})

const lowerOptions = Effect.fn("OpenAIChat.lowerOptions")(function* (request: LLMRequest) {
  const store = OpenAIOptions.store(request)
  const promptCacheKey = OpenAIOptions.promptCacheKey(request)
  const reasoningEffort = OpenAIOptions.reasoningEffort(request)
  return {
    ...(store !== undefined ? { store } : {}),
    ...(promptCacheKey ? { prompt_cache_key: promptCacheKey } : {}),
    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
  }
})

const fromRequest = Effect.fn("OpenAIChat.fromRequest")(function* (request: LLMRequest) {
  const generation = request.generation
  const toolSchemaCompatibility = request.model.compatibility?.toolSchema
  const prompted = PromptedTools.isPrompted(request)
  process.stderr.write(
    `[stage] mark:body-decided at=${Date.now()} pid=${process.pid} model=${request.model.id} prompted=${prompted} tools=${request.tools.length} toolChoice=${JSON.stringify(request.toolChoice ?? null)} channel=${request.toolChannel ?? "model"} compat=${
      request.model.compatibility?.toolChannel ?? "none"
    } messages=${request.messages.length}\n`,
  )
  return {
    model: request.model.id,
    messages: yield* lowerMessages(request),
    tools:
      prompted || request.tools.length === 0
        ? undefined
        : request.tools.map((tool) =>
            lowerTool(tool, ToolSchemaProjection.modelCompatibility(tool.inputSchema, toolSchemaCompatibility)),
          ),
    tool_choice: prompted || !request.toolChoice ? undefined : yield* lowerToolChoice(request.toolChoice),
    ...(request.responseFormat === undefined
      ? {}
      : { response_format: yield* lowerResponseFormat(request.responseFormat) }),
    stream: true as const,
    stream_options: { include_usage: true },
    max_tokens: generation?.maxTokens,
    temperature: generation?.temperature,
    top_p: generation?.topP,
    top_k: generation?.topK,
    frequency_penalty: generation?.frequencyPenalty,
    presence_penalty: generation?.presencePenalty,
    seed: generation?.seed,
    stop: generation?.stop,
    ...(yield* lowerOptions(request)),
  }
})

const mapFinishReason = (reason: string | null | undefined): FinishReason => {
  if (reason === "stop") return "stop"
  if (reason === "length") return "length"
  if (reason === "content_filter") return "content-filter"
  if (reason === "function_call" || reason === "tool_calls") return "tool-calls"
  return "unknown"
}

const canonicalToolName = (raw: string | null | undefined, allowed: ReadonlyArray<string>): string | undefined => {
  if (!raw) return undefined
  return resolveToolName(raw, allowed) ?? raw
}

const mapUsage = (usage: OpenAIChatEvent["usage"]): Usage | undefined => {
  if (!usage) return undefined
  const cached = usage.prompt_tokens_details?.cached_tokens
  const reasoning = usage.completion_tokens_details?.reasoning_tokens
  const nonCached = ProviderShared.subtractTokens(usage.prompt_tokens, cached)
  return new Usage({
    inputTokens: usage.prompt_tokens,
    outputTokens: usage.completion_tokens,
    nonCachedInputTokens: nonCached,
    cacheReadInputTokens: cached,
    reasoningTokens: reasoning,
    totalTokens: ProviderShared.totalTokens(usage.prompt_tokens, usage.completion_tokens, usage.total_tokens),
    providerMetadata: { openai: usage },
  })
}

const step = (state: ParserState, event: OpenAIChatEvent) =>
  Effect.gen(function* () {
    const events: LLMEvent[] = []
    const usage = mapUsage(event.usage) ?? state.usage
    const servedBy = state.servedBy ?? event.system_fingerprint ?? undefined
    const choice = event.choices[0]
    const finishReason = choice?.finish_reason ? mapFinishReason(choice.finish_reason) : state.finishReason
    const delta = choice?.delta
    const toolDeltas = delta?.tool_calls ?? []
    let tools = state.tools

    let lifecycle = state.lifecycle
    let reasoningSegment = state.reasoningSegment
    const endReasoning = () => {
      const id = `reasoning-${reasoningSegment}`
      if (!lifecycle.reasoning.has(id)) return
      lifecycle = Lifecycle.reasoningEnd(lifecycle, events, id)
      reasoningSegment += 1
    }

    const reasoningDelta = delta?.reasoning_content ?? delta?.reasoning
    const scored = TokenScores.of(choice?.logprobs?.content ?? [])
    const scoredMetadata = scored === undefined ? undefined : TokenScores.metadata(scored)
    if (reasoningDelta)
      lifecycle = Lifecycle.reasoningDelta(
        lifecycle,
        events,
        `reasoning-${reasoningSegment}`,
        reasoningDelta,
        reasoningFieldMetadata(delta?.reasoning_content ? "reasoning_content" : "reasoning"),
        scoredMetadata,
      )

    if (delta?.content) {
      endReasoning()
      lifecycle = Lifecycle.textDelta(lifecycle, events, "text-0", delta.content, reasoningDelta ? undefined : scoredMetadata)
    }
    const strayTokens =
      scored === undefined || reasoningDelta || delta?.content ? state.strayTokens : TokenScores.joined(state.strayTokens, scored)

    const readTokens = TokenScores.ofContext(event.context_logprobs)
    const contextTokens = readTokens === undefined ? state.contextTokens : TokenScores.joined(state.contextTokens, readTokens)

    if (toolDeltas.length) endReasoning()

    for (const tool of toolDeltas) {
      const result = ToolStream.appendOrStart(
        ADAPTER,
        tools,
        tool.index,
        {
          id: tool.id ?? undefined,
          name: canonicalToolName(tool.function?.name, state.allowedToolNames),
          text: tool.function?.arguments ?? "",
        },
        "OpenAI Chat tool call delta is missing id or name",
      )
      if (ToolStream.isError(result)) return yield* result
      tools = result.tools
      if (result.events.length) lifecycle = Lifecycle.stepStart(lifecycle, events)
      events.push(...result.events)
    }

    const finished =
      finishReason !== undefined && state.finishReason === undefined && Object.keys(tools).length > 0
        ? yield* ToolStream.finishAllRecoverable(ADAPTER, tools, () =>
            truncatedArgsInput("unexpected end of JSON input"),
          )
        : undefined

    return [
      {
        tools: finished?.tools ?? tools,
        toolCallEvents: finished?.events ?? state.toolCallEvents,
        usage,
        ...(servedBy === undefined ? {} : { servedBy }),
        finishReason,
        lifecycle,
        reasoningSegment,
        allowedToolNames: state.allowedToolNames,
        content: delta?.content ? state.content + delta.content : state.content,
        reasoning: reasoningDelta ? state.reasoning + reasoningDelta : state.reasoning,
        ...(strayTokens === undefined ? {} : { strayTokens }),
        ...(contextTokens === undefined ? {} : { contextTokens }),
      },
      events,
    ] as const
  })

const debrisOnly = (content: string) =>
  stripSpecialTokens(content)
    .replace(/<\/?think>/g, "")
    .trim().length === 0

const finalToolCallEvents = (state: ParserState): ReadonlyArray<LLMEvent> => {
  if (state.toolCallEvents.length > 0) return state.toolCallEvents
  const fromText = recoverToolCallsFromText(state.content, state.allowedToolNames)
  const calls =
    fromText.length > 0
      ? fromText
      : debrisOnly(state.content)
        ? recoverToolCallsFromText(state.reasoning, state.allowedToolNames)
        : []
  return calls.flatMap((call, index) => {
    const id = `call_recovered_${index}`
    return [
      LLMEvent.toolInputStart({ id, name: call.name }),
      LLMEvent.toolInputEnd({ id, name: call.name }),
      LLMEvent.toolCall({ id, name: call.name, input: Halt.safeParseArgs(call.arguments) }),
    ]
  })
}

const finishEvents = (state: ParserState): ReadonlyArray<LLMEvent> => {
  const pending = Halt.flushPendingToolCalls(state.tools)
  return Halt.haltEvents({
    lifecycle: state.lifecycle,
    toolCallEvents: pending.length > 0 ? [...state.toolCallEvents, ...pending] : finalToolCallEvents(state),
    finishReason: state.finishReason,
    usage: state.usage,
    ...(state.servedBy === undefined && state.strayTokens === undefined && state.contextTokens === undefined
      ? {}
      : {
          providerMetadata: {
            openai: {
              ...(state.servedBy === undefined ? {} : { system_fingerprint: state.servedBy }),
              ...(state.strayTokens === undefined ? {} : TokenScores.metadata(state.strayTokens)["openai"]),
              ...(state.contextTokens === undefined ? {} : { [TokenScores.CONTEXT_KEY]: state.contextTokens }),
            },
          },
        }),
  })
}

export const protocol = Protocol.make({
  id: ADAPTER,
  body: {
    schema: OpenAIChatBody,
    from: fromRequest,
    conversation: { name: "messages", read: (body) => body.messages },
  },
  stream: {
    event: Protocol.jsonEvent(OpenAIChatEvent),
    initial: (request) => ({
      tools: ToolStream.empty<number>(),
      toolCallEvents: [],
      lifecycle: Lifecycle.initial(),
      reasoningSegment: 0,
      allowedToolNames: [...new Set([...request.tools.map((tool) => tool.name), ...(request.callableTools ?? [])])],
      content: "",
      reasoning: "",
    }),
    step,
    onHalt: finishEvents,
  },
})

export const httpTransport = HttpTransport.sseJson.with<OpenAIChatBody>()

export const route = Route.make({
  id: ADAPTER,
  provider: "openai",
  protocol,
  endpoint: Endpoint.path(PATH, { baseURL: DEFAULT_BASE_URL }),
  auth: Auth.none,
  transport: httpTransport,
})

export * as OpenAIChat from "./openai-chat"
