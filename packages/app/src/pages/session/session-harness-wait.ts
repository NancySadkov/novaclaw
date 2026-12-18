export interface HarnessWaitAttempt {
  readonly state: string
  readonly phase: "drain" | "waiting" | "provider" | "tool" | "maintenance"
  readonly toolName?: string
  readonly toolSideEffect?: "read" | "idempotent-write" | "non-idempotent" | "external-unknown"
  readonly toolState?: "dispatched" | "settled"
  readonly heartbeatAt?: number
}

const FILE_TOOLS = new Set([
  "apply_patch",
  "edit",
  "glob",
  "grep",
  "list",
  "read",
  "read_hex",
  "read-hex",
  "trash",
  "write",
  "write_hex",
  "write-hex",
])
const THREAD_TOOLS = new Set(["colleague", "session", "spawn", "spawn_agent", "wait"])

const WORKER_SILENCE_MS = 30_000

export interface Writing {
  readonly name: string
  readonly target?: string
  readonly chars: number
}

export const writingLabel = (writing: Writing): string =>
  `Writing ${writing.target ?? writing.name}… ${writing.chars.toLocaleString("en-US")} characters so far`

export const harnessWaitLabel = (
  attempt: HarnessWaitAttempt | undefined,
  options?: { readonly transcriptReconciliation?: boolean; readonly now?: number; readonly writing?: Writing },
): string | undefined => {
  if (options?.transcriptReconciliation) return "Syncing the transcript…"
  if (!attempt) return undefined
  const workerSilent =
    attempt.heartbeatAt !== undefined && (options?.now ?? Date.now()) - attempt.heartbeatAt > WORKER_SILENCE_MS
  if (attempt.state === "recovering") return workerSilent ? "Waiting for a worker…" : "Recovering the agent…"
  if (attempt.state === "paused") return "Waiting for recovery approval…"
  if (attempt.state === "starting" && workerSilent) return "Waiting for a worker…"
  if (attempt.phase === "waiting") return "Waiting for a free slot on the model…"
  if (attempt.phase === "provider") return options?.writing ? writingLabel(options.writing) : "Waiting for the model…"
  if (attempt.phase === "maintenance") return "Waiting for maintenance…"
  if (attempt.phase !== "tool" || attempt.toolState === "settled") return undefined

  const name = attempt.toolName?.toLowerCase()
  if (!name) return "Waiting for a tool…"
  if (name === "bash" || name === "bash_jobs" || name === "bash-jobs") return "Waiting for a shell command…"
  if (THREAD_TOOLS.has(name)) return "Syncing with another thread…"
  if (FILE_TOOLS.has(name)) return "Waiting for file access…"
  if (name === "computer") return "Waiting for computer control…"
  return `Waiting for ${attempt.toolName}…`
}
