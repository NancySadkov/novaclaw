import type { ToolDefinition } from "../../tool.js"
import type { Registration } from "./registration.js"

export interface ToolHooks {
  readonly register: (name: string, definition: ToolDefinition) => Promise<Registration>
}
