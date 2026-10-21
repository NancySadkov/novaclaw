import { startChat } from "@/apps/agent-list"
import { rootsToClear, type SessionLike } from "@/apps/roster-live"
import { isSessionNotFoundError } from "@/utils/server-errors"

type ClearChatClient = {
  agent: { chats: (query: { agentID: string }) => Promise<unknown> }
} & Parameters<typeof startChat>[0] & {
    session: { remove: (input: { sessionID: string }) => Promise<{ error?: unknown }> }
  }

const everyOfficerChat = async (input: {
  client: { agent: { chats: (query: { agentID: string }) => Promise<unknown> } }
  agentID: string
}): Promise<readonly SessionLike[]> => {
  const response = (await input.client.agent.chats({ agentID: input.agentID })) as {
    data?: { data?: ReadonlyArray<{ id?: string; title?: string; directory?: string; archived?: number | null }> }
  }
  const rows = response?.data?.data
  if (!Array.isArray(rows)) throw new Error(`the instance answered ${input.agentID}'s chats with no list`)
  return rows.flatMap((row) =>
    row.id
      ? [
          {
            id: row.id,
            agent: input.agentID,
            parentID: undefined,
            location: row.directory ? { directory: row.directory } : undefined,
            time: { created: 0, updated: 0, archived: row.archived ?? undefined },
          } as unknown as SessionLike,
        ]
      : [],
  )
}

type ClearOfficerChatInput = {
  client: ClearChatClient
  agentID: string
  name: string
  pathname: string
  onReplacementFailed: (sessionIDs: string[]) => void
}

type ClearedChat = {
  readonly successor: string
  readonly removed: readonly string[]
  readonly alreadyGone: readonly string[]
}

const TRANSPORT_RETRY_DELAYS_MS = [200, 600, 1_500, 4_000, 8_000] as const

const neverReachedTheInstance = (error: unknown) => error instanceof TypeError

export async function clearOfficerChat(input: ClearOfficerChatInput): Promise<ClearedChat | undefined> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await removeEveryRootAndOpenSuccessor(input)
    } catch (error) {
      const delay = TRANSPORT_RETRY_DELAYS_MS[attempt]
      if (!neverReachedTheInstance(error) || delay === undefined) throw error
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

async function removeEveryRootAndOpenSuccessor(input: ClearOfficerChatInput): Promise<ClearedChat | undefined> {
  const targets = rootsToClear(await everyOfficerChat(input), input.agentID, input.pathname)
  if (targets.length === 0) return undefined
  const removed: string[] = []
  const alreadyGone: string[] = []
  for (const target of targets) {
    const result = await input.client.session.remove({ sessionID: target.id })
    if (result.error) {
      if (isSessionNotFoundError(result.error, target.id)) {
        alreadyGone.push(target.id)
        removed.push(target.id)
        continue
      }
      throw result.error
    }
    removed.push(target.id)
  }
  try {
    const successor = await startChat(input.client, { agentID: input.agentID, title: input.name })
    if (successor === undefined) throw new Error("The replacement chat could not be opened. Open the officer to retry.")
    return { successor, removed, alreadyGone }
  } catch (error) {
    input.onReplacementFailed(removed)
    throw error
  }
}
