export * as SessionRecoveryDecision from "./recovery-decision"

import type { SessionExecutionAttempt } from "./execution-attempt"

export type Action = "retry" | "continue" | "inspect"
export type Reason =
  | "before-side-effect"
  | "partial-provider-output"
  | "settled-tool"
  | "replay-safe-tool"
  | "outcome-unknown"

export interface Decision {
  readonly action: Action
  readonly reason: Reason
  readonly automatic: boolean
}

export function decide(input: {
  readonly phase: SessionExecutionAttempt.Phase
  readonly checkpointed: boolean
  readonly failureCount: number
  readonly toolSideEffect?: SessionExecutionAttempt.ToolSideEffect
  readonly toolState?: "dispatched" | "settled"
}): Decision {
  if (input.phase === "tool") {
    if (!input.checkpointed && input.toolState === "dispatched" && input.toolSideEffect === "read")
      return { action: "retry", reason: "replay-safe-tool", automatic: true }
    return input.checkpointed
      ? { action: "continue", reason: "settled-tool", automatic: true }
      : { action: "inspect", reason: "outcome-unknown", automatic: true }
  }

  if (input.phase === "provider" && input.checkpointed)
    return { action: "continue", reason: "partial-provider-output", automatic: true }

  return { action: "retry", reason: "before-side-effect", automatic: true }
}
