export * as FinishRecovery from "./finish-recovery"

import type { FinishReason } from "@novaclaw/llm"


export const MAX_RECOVERIES = 1

const LENGTH: FinishReason = "length"

export const isTruncated = (reason: string | undefined): boolean => reason === LENGTH

export interface State {
  recoveries: number
}

export type Decision =
  | { readonly kind: "none" }
  /** Steer `message` (through `SessionInput.steer`, which stamps the 1N provenance prefix). */
  | { readonly kind: "continue"; readonly message: string }
  /** Surface `notice` to the user and end the drain rather than truncate again. */
  | { readonly kind: "stop"; readonly notice: string }

export const initialState = (): State => ({ recoveries: 0 })

const CONTINUE_MESSAGE =
  "Your previous response was cut off by the model's output-token limit — it stopped mid-way, not " +
  "because the work was finished. Continue from exactly where it stopped, and do not repeat or redo " +
  "anything you already completed. First re-read the file or tool result you were working on so you " +
  "continue from its real current state, then take ONE small next action that fits comfortably inside " +
  "a single response."

const STOP_NOTICE =
  "⏸️ The model ran out of output tokens twice in a row, so this run paused instead of looping on " +
  "truncated answers. Raise the model's output/reasoning budget, or ask for the work in smaller " +
  "pieces — then send any message to continue."

export function decide(reason: string | undefined, needsContinuation: boolean, state: State): Decision {
  if (reason !== LENGTH || needsContinuation) return { kind: "none" }
  if (state.recoveries < MAX_RECOVERIES) {
    state.recoveries++
    return { kind: "continue", message: CONTINUE_MESSAGE }
  }
  return { kind: "stop", notice: STOP_NOTICE }
}
