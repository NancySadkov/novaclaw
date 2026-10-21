export type ToolPart = {
  id: string
  tool: string
  state: { status: string; metadata?: Record<string, unknown>; [key: string]: unknown }
  [key: string]: unknown
}
