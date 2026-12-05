import { ToolDefinition } from "@novaclaw/llm"
import { fill, fillDeep } from "./variables"

export const filledTool = (tool: ToolDefinition, values: Readonly<Record<string, string>>): ToolDefinition => {
  if (!tool.description.includes("#<") && !JSON.stringify(tool.inputSchema).includes("#<")) return tool
  return new ToolDefinition({
    ...tool,
    description: fill(tool.description, values),
    inputSchema: fillDeep(tool.inputSchema, values),
  })
}

export const filledTools = (tools: readonly ToolDefinition[], values: Readonly<Record<string, string>>): ToolDefinition[] =>
  tools.map((tool) => filledTool(tool, values))
