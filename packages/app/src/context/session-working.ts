import type { SessionStatus } from "@novaclaw/sdk/v2/client"

export function isSessionWorking(
  status: SessionStatus | undefined,
  execution?: {
    readonly state: "starting" | "busy" | "recovering" | "paused" | "failed" | "interrupted" | "settled"
    readonly stopping?: boolean
  },
): boolean {
  if (execution?.stopping) return true
  if (status?.type === "waiting") return false
  if (execution) return execution.state === "starting" || execution.state === "busy" || execution.state === "recovering"
  const type = status?.type
  return type === "busy" || type === "retry"
}
