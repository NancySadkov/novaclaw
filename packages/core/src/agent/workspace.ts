export * as AgentWorkspace from "./workspace"

import { Scratch } from "../scratch"
import type { SessionMessage } from "../session/message"
import { applySteerProvenance } from "../session/steer-provenance"
import { displayPath } from "../util/path"


export const folderFor = (input: {
  readonly agentID: string
  readonly directory: string | undefined
  readonly kind: "agent" | "chat" | "human"
}): string => {
  const configured = input.kind === "agent" ? input.directory?.trim() : undefined
  return configured ? configured : Scratch.forAgent(input.agentID)
}

export const isOwnScratch = (input: { readonly agentID: string; readonly directory: string | undefined }): boolean =>
  folderFor({ ...input, kind: "agent" }) === Scratch.forAgent(input.agentID)

export const moved = (input: {
  readonly agentID: string
  readonly from: string | undefined
  readonly to: string | undefined
}): boolean =>
  folderFor({ agentID: input.agentID, directory: input.from, kind: "agent" }) !==
  folderFor({ agentID: input.agentID, directory: input.to, kind: "agent" })

export const hasModelOutput = (messages: readonly SessionMessage.Message[]): boolean =>
  messages.some(
    (message) =>
      message.type === "compaction" ||
      (message.type === "assistant" &&
        message.content.some((part) => {
          if (part.type === "text" || part.type === "reasoning") return part.text.trim().length > 0
          return part.state.status !== "pending" || part.state.input.trim().length > 0
        })),
  )

export const reassignmentNotice = (input: {
  readonly from: string
  readonly to: string
  readonly ownScratch: boolean
}): string =>
  applySteerProvenance(
    input.ownScratch
      ? `Your assignment changed: you are no longer on ${displayPath(input.from)}, and your folder is your own ` +
          `workspace (${displayPath(input.to)}) again. Your previous conversation has been filed and THIS chat starts ` +
          `fresh, rooted in ${displayPath(input.to)} — so everything you read or write here happens in the right ` +
          `place. Anything you were part-way through in the old chat is not yours to finish; say so if ` +
          `it matters, and wait for the next thing you are asked.`
      : `Your assignment changed: your folder is now ${displayPath(input.to)}, not ${displayPath(input.from)}. Your previous ` +
          `conversation has been filed and THIS chat starts fresh, rooted in ${displayPath(input.to)} — so the new ` +
          `project's files are the ones you will find here. Anything you were part-way through in the ` +
          `old chat is not yours to carry over; say so if it matters, and wait for the next thing you ` +
          `are asked.`,
  )
