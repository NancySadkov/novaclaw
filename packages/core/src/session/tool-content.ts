export * as SessionToolContent from "./tool-content"

import type { SessionMessage } from "./message"

export interface Result {
  readonly content: SessionMessage.ToolStateCompleted["content"]
  readonly structured: unknown
}

const scalar = (value: unknown): string | undefined =>
  typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : undefined

const json = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? ""
  } catch {
    return String(value)
  }
}

export const readable = (structured: unknown): string => {
  if (structured === undefined || structured === null) return ""
  const plain = scalar(structured)
  if (plain !== undefined) return plain
  if (Array.isArray(structured)) return structured.length === 0 ? "" : json(structured)
  if (typeof structured !== "object") return ""
  return Object.entries(structured as Record<string, unknown>)
    .flatMap(([key, value]) => {
      if (value === undefined || value === null) return []
      const text = scalar(value)
      if (text === undefined) return [`${key}: ${json(value)}`]
      return text.includes("\n") ? [`${key}:\n${text}`] : [`${key}: ${text}`]
    })
    .join("\n")
}

export const serialize = (result: Result): string => {
  const content = result.content
    .map((item) =>
      item.type === "text" ? item.text : `[Attached ${item.mime}${item.name === undefined ? "" : `: ${item.name}`}]`,
    )
    .join("\n")
  return content.trim() === "" ? readable(result.structured) : content
}

export const stateText = (state: SessionMessage.ToolState): string | undefined => {
  if (state.status === "completed") return serialize(state)
  if (state.status === "error") return state.error.message
  return undefined
}
