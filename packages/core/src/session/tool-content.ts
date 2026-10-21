export * as SessionToolContent from "./tool-content"

import type { SessionMessage } from "./message"

export const serialize = (content: SessionMessage.ToolStateCompleted["content"]): string =>
  content
    .map((item) =>
      item.type === "text" ? item.text : `[Attached ${item.mime}${item.name === undefined ? "" : `: ${item.name}`}]`,
    )
    .join("\n")

export const stateText = (state: SessionMessage.ToolState): string | undefined => {
  if (state.status === "completed") return serialize(state.content)
  if (state.status === "error") return state.error.message
  return undefined
}
