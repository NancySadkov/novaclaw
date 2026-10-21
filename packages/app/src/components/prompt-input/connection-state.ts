import type { ServerStreamStatus } from "@/context/server-sdk"

export function reconnectingPromptAttempt(status: ServerStreamStatus, attempt: number): number | undefined {
  if (status === "connected") return undefined
  return Math.max(1, Math.floor(attempt))
}
