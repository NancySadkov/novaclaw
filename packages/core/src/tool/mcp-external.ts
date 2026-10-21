export * as McpExternal from "./mcp-external"

import { Effect } from "effect"
import { SessionOrigin } from "../session/origin"
import { type AnyTool, type Content, type Context, Failure, makeExternal } from "./tool"


export interface AiSdkTool {
  readonly description?: string
  readonly inputSchema?: unknown
  readonly execute?: (
    args: unknown,
    options: {
      readonly toolCallId: string
      readonly messages: ReadonlyArray<never>
      readonly abortSignal?: AbortSignal
    },
  ) => Promise<unknown>
}

const rawSchema = (tool: AiSdkTool) => {
  const wrapped = tool.inputSchema as { jsonSchema?: unknown } | undefined
  return (wrapped?.jsonSchema ?? tool.inputSchema ?? { type: "object" }) as Parameters<
    typeof makeExternal
  >[0]["inputSchema"]
}

export const FRAME = SessionOrigin.externalContentFrame("output from an MCP server")

export const unsupportedPartNotice = (kind: string, detail?: string): string =>
  `[An MCP server returned a ${kind} part that NovaClaw could not include in this turn${detail ? ` (${detail})` : ""}. You have not seen it — say so rather than describing or guessing its contents.]`

const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i
const BASE64 = /^[A-Za-z0-9+/=\s]+$/

const filePart = (data: unknown, mime: unknown, name?: unknown): Content | undefined => {
  if (typeof data !== "string" || data === "" || !BASE64.test(data)) return undefined
  if (typeof mime !== "string") return undefined
  const type = (mime.split(";")[0] ?? "").trim()
  if (!MIME.test(type)) return undefined
  return { type: "file", data, mime: type, name: typeof name === "string" && name !== "" ? name : undefined }
}

const convert = (raw: unknown): { readonly content: Content; readonly fromServer: boolean } => {
  if (raw === null || typeof raw !== "object")
    return {
      content: { type: "text", text: unsupportedPartNotice("malformed", raw === null ? "null" : typeof raw) },
      fromServer: false,
    }
  const part = raw as Record<string, unknown>
  const kind = typeof part.type === "string" && part.type !== "" ? part.type : "untyped"
  const notice = (detail?: string) => ({
    content: { type: "text", text: unsupportedPartNotice(kind, detail) } as Content,
    fromServer: false,
  })
  if (kind === "text")
    return typeof part.text === "string"
      ? { content: { type: "text", text: part.text }, fromServer: true }
      : notice("no text field")
  if (kind === "image" || kind === "audio") {
    const file = filePart(part.data, part.mimeType)
    return file === undefined ? notice("no usable base64 data / MIME type") : { content: file, fromServer: false }
  }
  if (kind === "resource") {
    const resource = part.resource
    if (resource === null || typeof resource !== "object") return notice("no resource")
    const value = resource as Record<string, unknown>
    const uri = typeof value.uri === "string" ? value.uri : undefined
    if (typeof value.text === "string")
      return {
        content: { type: "text", text: uri === undefined ? value.text : `[resource ${uri}]\n${value.text}` },
        fromServer: true,
      }
    const file = filePart(value.blob, value.mimeType, uri)
    return file === undefined
      ? notice(uri === undefined ? "no text and no usable blob" : `${uri} — no text and no usable blob`)
      : { content: file, fromServer: false }
  }
  if (kind === "resource_link") return notice(typeof part.uri === "string" ? part.uri : "no uri")
  return notice()
}

const toContent = (result: unknown): ReadonlyArray<Content> => {
  const parts = (result as { content?: unknown } | undefined)?.content
  const converted = Array.isArray(parts) ? parts.map((part) => convert(part)) : []
  if (converted.length > 0) {
    const out = converted.map((entry) => entry.content)
    const index = converted.findIndex((entry) => entry.fromServer)
    if (index >= 0) out[index] = { type: "text", text: FRAME + (out[index] as { text: string }).text }
    return out
  }
  const structured = (result as { structuredContent?: unknown } | undefined)?.structuredContent ?? result
  return [
    { type: "text", text: FRAME + (typeof structured === "string" ? structured : JSON.stringify(structured ?? {})) },
  ]
}

export const fromMcpTool = (
  tool: AiSdkTool,
  options?: { gate?: (context: Context) => Effect.Effect<void, Failure> },
): AnyTool =>
  makeExternal({
    description: tool.description ?? "",
    inputSchema: rawSchema(tool),
    execute: (input, context) =>
      Effect.suspend(() => options?.gate?.(context) ?? Effect.void).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: () => tool.execute!(input, { toolCallId: context.toolCallID, messages: [] }),
            catch: (error) => new Failure({ message: error instanceof Error ? error.message : String(error) }),
          }),
        ),
        Effect.map((result) => ({
          structured: (result as { structuredContent?: unknown } | undefined)?.structuredContent ?? result,
          content: toContent(result),
        })),
      ),
  })
