
import type { LLMRequest, ToolDefinition } from "../../schema/messages"

const describe = (tool: ToolDefinition): string =>
  `- ${tool.name}: ${tool.description?.trim() || "(no description)"}\n  arguments: ${JSON.stringify(tool.inputSchema)}`

export const INSTRUCTION =
  "To use a tool, reply with NOTHING but a single line of JSON — no code fence, no tags, no prose " +
  'before or after: {"name":"<tool name>","arguments":{…}}. ' +
  "Use a tool only when you need it; otherwise answer normally. Never invent a tool name: only the " +
  "tools listed below exist."

export const promptedToolsSection = (tools: ReadonlyArray<ToolDefinition>): string | undefined =>
  tools.length === 0 ? undefined : `# Tools\n\n${INSTRUCTION}\n\n${tools.map(describe).join("\n")}`

export const isPrompted = (request: LLMRequest): boolean =>
  (request.toolChannel ?? request.model.compatibility?.toolChannel) === "prompted"

export * as PromptedTools from "./prompted-tools"
