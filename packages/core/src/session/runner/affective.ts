export * as Affective from "./affective"


import type { SessionMessage } from "../message"
import { SessionToolContent } from "../tool-content"
import { Affective as Core } from "../../affective"

export type { Mood, Observed, SamplingBase, SamplingOverride } from "../../affective"
export const calmMood = Core.calmMood
export const appraiseObserved = Core.appraiseObserved
export const toSampling = Core.toSampling
export const intervention = Core.intervention
export const FRUST_INTERVENE = Core.FRUST_INTERVENE
export const URGENCY_INTERVENE = Core.URGENCY_INTERVENE

export function observe(context: ReadonlyArray<SessionMessage.Message>): Core.Observed {
  let toolResult: string | undefined
  let action: string | undefined
  let assistantText: string | undefined
  let acted = false
  for (const message of context) {
    if (message.type !== "assistant") continue
    let sawTool = false
    for (const part of message.content) {
      if (part.type === "tool") {
        sawTool = true
        const input = typeof part.state.input === "string" ? part.state.input : JSON.stringify(part.state.input)
        action = `${part.name}(${input})`
        toolResult = SessionToolContent.stateText(part.state)
      }
      if (part.type === "text" && part.text.trim()) assistantText = part.text
    }
    acted = sawTool
  }
  return { toolResult, action, assistantText, acted }
}

export function appraise(mood: Core.Mood, context: ReadonlyArray<SessionMessage.Message>): Core.Mood {
  return Core.appraiseObserved(mood, observe(context))
}
