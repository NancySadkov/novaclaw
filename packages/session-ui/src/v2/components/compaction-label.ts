export type UnsummarizedFold = "no-slot" | "slice-ended" | "unsummarized"

export const unsummarizedFold = (metadata: Readonly<Record<string, unknown>> | undefined): UnsummarizedFold | undefined => {
  if (metadata?.["compaction.mode"] !== "deterministic" || metadata["compaction.break"] === true) return undefined
  const failure = metadata["compaction.summary.failure"]
  if (failure === "no-free-slot") return "no-slot"
  if (failure === "slice-ended") return "slice-ended"
  if (failure === "not-attempted") return undefined
  return "unsummarized"
}
