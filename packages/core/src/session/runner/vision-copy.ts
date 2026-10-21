export * as VisionCopy from "./vision-copy"

import type { ToolDefinition } from "@novaclaw/llm"
import { ReadTool } from "../../tool/read"

export const forCapabilities = (
  definitions: ReadonlyArray<ToolDefinition>,
  declared: ReadonlyArray<string> | undefined,
): ReadonlyArray<ToolDefinition> => {
  if (declared === undefined || declared.length === 0) return definitions
  if (declared.some((entry) => entry.toLowerCase().trim().startsWith("image"))) return definitions
  if (!definitions.some((tool) => tool.name === ReadTool.name && tool.description === ReadTool.DESCRIPTION))
    return definitions
  return definitions.map((tool) =>
    tool.name === ReadTool.name && tool.description === ReadTool.DESCRIPTION
      ? ({ ...tool, description: ReadTool.DESCRIPTION_TEXT_ONLY } as ToolDefinition)
      : tool,
  )
}
