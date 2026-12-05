import { describe, expect, test } from "bun:test"
import { LLM, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import * as AnthropicMessages from "@novaclaw/llm/protocols/anthropic-messages"
import { ProviderDispatch } from "@novaclaw/core/session/runner/provider-dispatch"

const asked = (request: LLMRequest) =>
  (request.http?.body as { chat_template_kwargs?: Record<string, unknown> } | undefined)?.chat_template_kwargs

describe("a colleague that thinks asks a chat-template server to think", () => {
  test("a dense-by-default model behind a chat template is asked to think", () => {
    const model = Model.make({ id: "qwen", provider: "local", route: OpenAIChat.route })
    expect(asked(ProviderDispatch.withHostedReasoning(LLM.request({ model, messages: [] })))).toEqual({ enable_thinking: true, preserve_thinking: true })
  })

  test("what the provider or model already says about thinking is kept, either way, and other template options stay", () => {
    const off = Model.make({
      id: "qwen",
      provider: "local",
      route: OpenAIChat.route,
      defaults: { http: { body: { chat_template_kwargs: { enable_thinking: false } } } },
    })
    expect(asked(ProviderDispatch.withHostedReasoning(LLM.request({ model: off, messages: [] })))).toEqual({ enable_thinking: false, preserve_thinking: true })
    const on = Model.make({ id: "qwen", provider: "local", route: OpenAIChat.route })
    const explicit = LLM.request({ model: on, messages: [], http: { body: { chat_template_kwargs: { enable_thinking: false, other: 1 } } } })
    expect(asked(ProviderDispatch.withHostedReasoning(explicit))).toEqual({ enable_thinking: false, other: 1, preserve_thinking: true })
    const other = LLM.request({ model: on, messages: [], http: { body: { chat_template_kwargs: { other: 1 } } } })
    expect(asked(ProviderDispatch.withHostedReasoning(other))).toEqual({ other: 1, enable_thinking: true, preserve_thinking: true })
  })

  test("past thinking stays in the prompt, so a later message never rewrites the cached prefix", () => {
    const model = Model.make({ id: "qwen", provider: "local", route: OpenAIChat.route })
    const chosen = LLM.request({ model, messages: [], http: { body: { chat_template_kwargs: { preserve_thinking: false } } } })
    expect(asked(ProviderDispatch.withHostedReasoning(chosen))).toEqual({ preserve_thinking: false, enable_thinking: true })
  })

  test("a hosted API that does not take chat-template options is left alone", () => {
    const model = Model.make({ id: "claude", provider: "anthropic", route: AnthropicMessages.route })
    const request = LLM.request({ model, messages: [] })
    expect(ProviderDispatch.withHostedReasoning(request)).toBe(request)
  })
})
