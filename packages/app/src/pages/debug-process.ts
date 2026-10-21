import type { NovaclawClient, SessionV2Info } from "@novaclaw/sdk/v2/client"

export async function listDebugSessions(client: NovaclawClient): Promise<SessionV2Info[]> {
  const rows: SessionV2Info[] = []
  const seenCursors = new Set<string>()
  let cursor: string | undefined

  while (true) {
    const response = await client.v2.session.list({
      limit: 200,
      ...(cursor === undefined ? {} : { cursor }),
    })
    rows.push(...(response.data?.data ?? []))

    const next = response.data?.cursor?.next
    if (next === undefined || next === null || next === "") return rows
    if (seenCursors.has(next)) throw new Error("The instance returned a repeated session-list cursor")
    seenCursors.add(next)
    cursor = next
  }
}

export async function listDebugActiveSessions(
  client: NovaclawClient,
): Promise<Record<string, { readonly type: "running" }>> {
  const response = await client.v2.session.active()
  const data = response.data?.data
  if (data === undefined || data === null || typeof data !== "object") return {}
  return Object.fromEntries(Object.keys(data).map((id) => [id, { type: "running" as const }]))
}
