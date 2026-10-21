export * as PostfixPrompt from "./postfix-prompt"

import { LLM, Message, type LLMRequest } from "@novaclaw/llm"

export const append = (
  prefix: LLMRequest,
  instruction: string,
  options: { readonly maxTokens?: number; readonly disableTools?: boolean } = {},
): LLMRequest =>
  LLM.request({
    ...LLM.requestInput(prefix),
    messages: [...prefix.messages, Message.user(instruction)],
    ...(options.maxTokens === undefined ? {} : { generation: { ...prefix.generation, maxTokens: options.maxTokens } }),
    ...(options.disableTools ? { callableTools: [], toolChoice: "none" as const } : {}),
  })
