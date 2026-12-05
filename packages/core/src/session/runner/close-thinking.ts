export * as CloseThinking from "./close-thinking"

import { LLM, Message, type LLMRequest } from "@novaclaw/llm"

export const OPEN = "<think>\n"
export const CLOSE = "\n</think>\n\n"
export const SPENT = "My thinking budget is spent, so I act now: I call a tool if one is needed, otherwise I answer."
export const HARNESS_QUESTION =
  "This is a question from the harness, not a task: I answer it directly, as asked, with no tool call and no visceral."

export const thinkingEnabled = (request: LLMRequest): boolean => {
  const body = request.http?.body as { chat_template_kwargs?: { enable_thinking?: boolean } } | undefined
  return body?.chat_template_kwargs?.enable_thinking !== false
}

const CLOSES_THINKING_IN_PROMPT = new Set(["openai-chat"])

export const closableProtocol = (protocol: unknown): boolean => CLOSES_THINKING_IN_PROMPT.has(String(protocol))

export const closable = (request: LLMRequest): boolean => closableProtocol(request.model.route.protocol)

const prefillOf = (request: LLMRequest): string | undefined => {
  if ((request.http?.body as { continue_final_message?: unknown } | undefined)?.continue_final_message !== true)
    return undefined
  const last = request.messages.at(-1)
  if (last?.role !== "assistant") return undefined
  return last.content.map((part) => (part.type === "text" ? part.text : "")).join("")
}

export const answeringNow = (request: LLMRequest): boolean => prefillOf(request)?.endsWith(CLOSE) === true

const prefilled = (request: LLMRequest, prefill: string): LLMRequest => {
  const input = LLM.requestInput(request)
  const history = prefillOf(request) === undefined ? request.messages : request.messages.slice(0, -1)
  return LLM.request({
    ...input,
    messages: [...history, Message.assistant(prefill)],
    http: {
      ...(input.http ?? {}),
      body: { ...(input.http?.body ?? {}), continue_final_message: true, add_generation_prompt: false },
    },
  })
}

export const continuing = (request: LLMRequest, thought: string, closed: boolean): LLMRequest =>
  prefilled(request, OPEN + thought + (closed ? CLOSE : "\n"))

export const resumingThought = (request: LLMRequest, thought: string): LLMRequest => prefilled(request, OPEN + thought)

export const resumingAnswer = (request: LLMRequest, thought: string | undefined, answer: string): LLMRequest =>
  prefilled(request, thought !== undefined && thinkingEnabled(request) ? OPEN + thought + CLOSE + answer : answer)

const closedWith = (request: LLMRequest, thought: string): LLMRequest => {
  if (!thinkingEnabled(request) || !closable(request)) return request
  if (answeringNow(request)) return request
  return continuing(request, thought, true)
}

export const answerNow = (request: LLMRequest): LLMRequest => closedWith(request, SPENT)

export const answerQuestion = (request: LLMRequest): LLMRequest => closedWith(request, HARNESS_QUESTION)
