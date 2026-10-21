import type { NovaclawClient, SessionMessage } from "@novaclaw/sdk/v2/client"
import { withRequestDeadline } from "@/utils/request-deadline"

export async function fetchNativeMessages(
  client: NovaclawClient,
  sessionID: string,
  options?: { limit?: number; order?: "asc" | "desc"; cursor?: string; signal?: AbortSignal },
): Promise<SessionMessage[] | undefined> {
  const response = await withRequestDeadline({
    label: "Loading this conversation",
    signal: options?.signal,
    run: (signal) =>
      client.v2.session.messages(
        { sessionID, limit: options?.limit ?? 50, order: options?.order, cursor: options?.cursor },
        { throwOnError: true, signal },
      ),
  })
  return response.data?.data
}
