export * as PromptDelta from "./prompt-delta"

import { diffLines } from "diff"

// A change to the system prompt is appended to the conversation rather than folded into the cached
// prefix, so the size of the announcement is a per-change cost. Announcing the whole source said
// "8.6 KB changed" for a one-line edit: on 2026-10-16 the platform line went from the msys answer
// to the host's own, and four officers each got their entire system prompt re-sent as a message —
// reading, to the agent, as if its own instructions had been repeated back to it by the user.
//
// Nothing here rewrites the prefix, so a cheap announcement is the whole point.

const CHANGED =
  "Your system prompt changed while this conversation was running. Only the lines below differ from the copy in your system message; every other line there still applies. A removed line ending in an ellipsis is quoted only up to that point - the full previous line is still in your system message."

const REPLACED = "Your system prompt changed while this conversation was running, and mostly not line by line. It now reads:"

const REMOVED_ECHO = 160

const mark = (part: { readonly value: string; readonly added?: boolean; readonly removed?: boolean }): string =>
  part.value
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      if (part.added === true) return `+ ${line}`
      const shown = line.length <= REMOVED_ECHO ? line : `${line.slice(0, REMOVED_ECHO).trimEnd()}…`
      return `- ${shown}`
    })
    .join("\n")

export const render = (previous: string, current: string): string => {
  if (previous === current) return current
  const changed = diffLines(previous, current).filter((part) => part.added === true || part.removed === true)
  const rewritten = changed.reduce((sum, part) => sum + part.value.length, 0) >= current.length
  if (rewritten) return `${REPLACED}\n\n${current}`
  const body = changed.map(mark).filter((text) => text.length > 0).join("\n")
  return body.length === 0 ? current : `${CHANGED}\n\n${body}`
}
