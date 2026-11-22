export * as PostfixPrompt from "./postfix-prompt"

import { LLM, Message, type LLMRequest } from "@novaclaw/llm"

export const append = (
  prefix: LLMRequest,
  instruction: string,
  options: {
    readonly maxTokens?: number
    readonly temperature?: number
    readonly disableTools?: boolean
    readonly forceTool?: string
  } = {},
): LLMRequest =>
  LLM.request({
    ...LLM.requestInput(prefix),
    messages: [...prefix.messages, Message.user(instruction)],
    ...(options.maxTokens === undefined && options.temperature === undefined
      ? {}
      : {
          generation: {
            ...prefix.generation,
            ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
            ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
          },
        }),
    ...(options.disableTools ? { callableTools: [], toolChoice: "none" as const } : {}),
    ...(options.forceTool === undefined ? {} : { toolChoice: options.forceTool }),
  })
