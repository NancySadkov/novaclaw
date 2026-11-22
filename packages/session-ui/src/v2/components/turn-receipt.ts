import type { SessionMessageAssistant } from "@novaclaw/sdk/v2"
import * as Timestamp from "@novaclaw/schema/time"

export type TurnTiming = NonNullable<SessionMessageAssistant["timing"]>
export type TurnPhaseTiming = TurnTiming["phases"][number]
export type ProviderAttemptTiming = TurnTiming["providerAttempts"][number]

export const RETIRED_PHASES = new Set(["prepare", "snapshot"])

const LABELS = {
  prepare: "Preparing your prompt",
  "context-load": "Gathering the conversation",
  "model-recovery": "Waiting for the model to recover",
  "request-build": "Building the request",
  "context-fit": "Fitting the context window",
  "memory-embed": "Preparing recall",
  "memory-search": "Recalling",
  "memory-rerank": "Choosing useful memories",
  compaction: "Compacting the conversation",
  "exit-review": "Reviewing the exit request",
  "nudge-judge": "Checking whether a nudge applies",
  "tool-summary": "Summarizing tool output",
  snapshot: "Checking your files",
  "snapshot-before": "Checking your files",
  "snapshot-after": "Checking what changed",
  "scheduler-wait": "Waiting for a turn",
  "provider-setup": "Preparing the model",
  "provider-prefill": "Waiting for the model",
  generation: "Writing the answer",
  "capability-queue": "Waiting for a service",
  "capability-load": "Starting a service",
  "capability-run": "Running a service",
} satisfies Record<TurnPhaseTiming["phase"], string>

const DETAIL_LABELS = {
  repository: "Repository",
  status: "Status scan",
  persist: "Snapshot index",
  hash: "Tree hash",
} satisfies Record<NonNullable<TurnPhaseTiming["details"]>[number]["phase"], string>

export const phaseLabels = LABELS
export const phaseLabel = (phase: TurnPhaseTiming["phase"]) => LABELS[phase]
export const detailLabel = (phase: NonNullable<TurnPhaseTiming["details"]>[number]["phase"]) => DETAIL_LABELS[phase]

export const elapsedMs = (startedAt: unknown, completedAt: unknown, now: unknown): number | undefined => {
  const elapsed = Timestamp.elapsedMillis(startedAt, completedAt ?? now)
  return elapsed === undefined ? undefined : Math.max(0, elapsed)
}

export type RecallInfo = NonNullable<TurnPhaseTiming["recall"]>

export const recallNote = (recall: RecallInfo | undefined): string | undefined => {
  if (recall === undefined) return undefined
  const count = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
  const head = `${count(recall.retrieved)} looked at, ${count(recall.shown)} shown`
  const cut = count(recall.omitted) > 0 ? `, ${count(recall.omitted)} did not fit` : ""
  const tokens = count(recall.tokens) > 0 ? ` · ~${count(recall.tokens)} tokens` : ""
  const degraded = [
    recall.vector === true ? undefined : "keywords only",
    recall.reranked === true ? undefined : "ranked without the model",
  ].filter((part): part is string => part !== undefined)
  return `${head}${cut}${tokens}${degraded.length > 0 ? ` · ${degraded.join(", ")}` : ""}`
}

export const completedRunSeconds = (startedAt: unknown, completedAt: unknown): string | undefined => {
  if (completedAt === undefined || completedAt === null) return undefined
  return seconds(elapsedMs(startedAt, completedAt, completedAt))
}

export const LONG_STAGE_MS = 10_000

export const longStageNote = (
  phase: TurnPhaseTiming["phase"],
  elapsed: number | undefined,
  context?: { imageAttachments?: number },
): string | undefined => {
  if (elapsed === undefined) return undefined
  if (elapsed < LONG_STAGE_MS) return undefined
  switch (phase) {
    case "scheduler-wait":
      return "Another session is using this model — this one starts when a slot frees up."
    case "provider-prefill":
      if (context?.imageAttachments === 1)
        return "The visual model is reading the attached image. Large images can take time."
      if ((context?.imageAttachments ?? 0) > 1)
        return "The visual model is reading the attached images. Large images can take time."
      return "Waiting for the model server..."
    case "model-recovery":
      return "The selected model is unavailable. NovaClaw will retry it when its recovery delay ends, or use a compatible healthy model if one becomes available."
    case "capability-load":
      return "Starting a service for the first time — later turns skip this."
    case "compaction":
      return undefined
    case "context-load":
    case "context-fit":
      return "A long conversation takes longer to assemble."
    case "snapshot":
    case "snapshot-before":
    case "snapshot-after":
      return "Comparing the working folder against the last snapshot. This is normally quick — a very large project or a busy disk makes it slower."
    default:
      return undefined
  }
}

export const seconds = (milliseconds: unknown): string | undefined =>
  typeof milliseconds === "number" && Number.isFinite(milliseconds) ? `${(milliseconds / 1000).toFixed(1)}s` : undefined

export const currentPhase = (timing: TurnTiming) => timing.phases.findLast((phase) => !phase.completedAt)

export const attemptLabel = (attempt: ProviderAttemptTiming) => {
  if (attempt.outcome === "retry") return `Retrying after attempt ${attempt.attempt}`
  if (attempt.outcome === "failed") return `Attempt ${attempt.attempt} failed`
  if (attempt.outcome === "interrupted") return `Attempt ${attempt.attempt} interrupted`
  return `Model attempt ${attempt.attempt}`
}

export const turnIsRunning = (status: string | undefined, executionOpen: boolean | undefined): boolean =>
  status === "waiting" ? false : (executionOpen ?? (status === "busy" || status === "retry"))

export const turnOutcome = (input: {
  readonly toolCount: number
  readonly acceptedExit?: { readonly result: string }
}): string | undefined => {
  if (input.toolCount <= 0 || input.acceptedExit === undefined) return undefined
  return input.acceptedExit.result.trim() || "Finished."
}
