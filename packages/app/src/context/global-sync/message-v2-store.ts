import { createStore, produce } from "solid-js/store"
import type { NovaclawClient, SessionMessage, V2Event } from "@novaclaw/sdk/v2/client"
import {
  appendMessage,
  applySessionNextEvent,
  isOptimistic,
  mergeNativeMessages,
} from "@novaclaw/session-ui/v2/message-fold"
export { OPTIMISTIC_METADATA_KEY } from "@novaclaw/session-ui/v2/message-fold"
import { fetchNativeMessages } from "./message-v2-fetch"
import { isSessionNotFoundError } from "@/utils/server-errors"
import { withRequestDeadline } from "@/utils/request-deadline"
import { OPEN_TAB_LIMIT } from "@/context/tab-retention"

export function createNativeMessageStore(client: NovaclawClient) {
  const [data, setData] = createStore({
    messages: {} as Record<string, SessionMessage[]>,
    terminalReconcile: {} as Record<string, number>,
  })
  const heldSessions = new Set<string>()
  const authoritativeLoadRev = new Map<string, number>()
  const authoritativeLoads = new Map<string, Promise<void>>()
  const holdSession = (sessionID: string) => {
    heldSessions.delete(sessionID)
    heldSessions.add(sessionID)
    while (heldSessions.size > OPEN_TAB_LIMIT) {
      const oldest = heldSessions.values().next().value
      if (oldest === undefined) return
      evict(oldest)
    }
  }
  const settleLatest = async (sessionID: string, signal?: AbortSignal): Promise<void> => {
    while (true) {
      signal?.throwIfAborted()
      const latest = authoritativeLoads.get(sessionID)
      if (!latest) return
      try {
        await withRequestDeadline({ label: "Loading this conversation", signal, run: () => latest })
      } catch (error) {
        if (authoritativeLoads.get(sessionID) !== latest) continue
        throw error
      }
      if (authoritativeLoads.get(sessionID) === latest) return
    }
  }

  const apply = (event: V2Event) => {
    const retired = retiredSession(event)
    if (retired !== undefined) return evict(retired)
    if (!event.type.startsWith("session.next.")) return
    const sessionID = (event.data as { sessionID?: string } | undefined)?.sessionID
    if (!sessionID || !heldSessions.has(sessionID)) return
    setData(
      "messages",
      produce((bySession) => {
        const list = (bySession[sessionID] ??= [])
        if (event.type === "session.next.prompted" || event.type === "session.next.prompt.cancelled") {
          const echoed = (event.data as { messageID?: string } | undefined)?.messageID
          const index = echoed === undefined ? -1 : list.findIndex((message) => message.id === echoed)
          if (index >= 0 && isOptimistic(list[index])) list.splice(index, 1)
        }
        applySessionNextEvent(list, event)
      }),
    )
    if (event.type === "session.next.step.ended") {
      const generation = (data.terminalReconcile[sessionID] ?? 0) + 1
      setData("terminalReconcile", sessionID, generation)
      void load(sessionID).catch(() => {})
    }
    if (event.type === "session.next.compaction.ended") void load(sessionID).catch(() => {})
  }

  const load = (
    sessionID: string,
    options?: { limit?: number; order?: "asc" | "desc"; cursor?: string; signal?: AbortSignal },
  ): Promise<void> => {
    holdSession(sessionID)
    const authoritative = options?.cursor === undefined
    const rev = authoritative ? (authoritativeLoadRev.get(sessionID) ?? 0) + 1 : undefined
    if (rev !== undefined) authoritativeLoadRev.set(sessionID, rev)
    const asOf = Date.now()
    const request = (async () => {
      let fetched: SessionMessage[] | undefined
      try {
        fetched = await fetchNativeMessages(client, sessionID, options)
      } catch (error) {
        if (authoritative && authoritativeLoadRev.get(sessionID) !== rev)
          return settleLatest(sessionID, options?.signal)
        if (!isSessionNotFoundError(error, sessionID)) throw error
        evict(sessionID)
        return
      }
      if (authoritative && authoritativeLoadRev.get(sessionID) !== rev) return settleLatest(sessionID, options?.signal)
      if (fetched === undefined) throw new Error("The instance did not return this conversation. Reconnecting.")
      setData(
        "messages",
        produce((bySession) => {
          bySession[sessionID] = mergeNativeMessages(bySession[sessionID] ?? [], fetched, {
            authoritative: options?.cursor === undefined,
            asOf,
          })
        }),
      )
      if (authoritative) setData("terminalReconcile", sessionID, 0)
    })()
    if (authoritative) authoritativeLoads.set(sessionID, request)
    return request
  }

  const optimistic = (sessionID: string, message: SessionMessage) => {
    holdSession(sessionID)
    setData(
      "messages",
      produce((bySession) => {
        appendMessage((bySession[sessionID] ??= []), message)
      }),
    )
  }

  const forget = (sessionID: string, messageID: string) =>
    setData(
      "messages",
      produce((bySession) => {
        const list = bySession[sessionID]
        if (!list) return
        const index = list.findIndex((message) => message.id === messageID)
        if (index >= 0 && isOptimistic(list[index])) list.splice(index, 1)
      }),
    )

  const evict = (sessionID: string) => {
    heldSessions.delete(sessionID)
    authoritativeLoadRev.set(sessionID, (authoritativeLoadRev.get(sessionID) ?? 0) + 1)
    authoritativeLoads.delete(sessionID)
    setData(
      "messages",
      produce((bySession) => {
        delete bySession[sessionID]
      }),
    )
    setData("terminalReconcile", sessionID, 0)
  }
  const retiredSession = (event: V2Event): string | undefined => {
    if (event.type !== "session.deleted" && event.type !== "session.updated") return undefined
    const info = (event.data as { info?: { id?: string; time?: { archived?: number } } } | undefined)?.info
    if (!info?.id) return undefined
    return event.type === "session.deleted" || info.time?.archived ? info.id : undefined
  }

  const reconcileAll = async (signal?: AbortSignal) => {
    const sessionIDs = [...heldSessions]
    const results = await Promise.allSettled(sessionIDs.map((sessionID) => load(sessionID, { signal })))
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected")
    if (failures.length)
      throw new AggregateError(
        failures.map((failure) => failure.reason),
        "transcript reconciliation failed",
      )
  }

  return {
    data,
    messages: (sessionID: string): SessionMessage[] | undefined => data.messages[sessionID],
    sessions: (): string[] => Object.keys(data.messages),
    apply,
    load,
    reconcileAll,
    reconciling: (sessionID: string) => (data.terminalReconcile[sessionID] ?? 0) > 0,
    optimistic,
    forget,
    evict,
  }
}

export type NativeMessageStore = ReturnType<typeof createNativeMessageStore>
