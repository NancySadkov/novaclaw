import { batch, createSignal, onCleanup, untrack } from "solid-js"
import type { Event } from "@novaclaw/sdk/v2/client"
import type { AgentLike } from "@/apps/contacts"
import { withRequestDeadline } from "@/utils/request-deadline"

export type AgentTaskEvent = Extract<Event, { type: "agent.coordination.updated" | "agent.coordination.removed" }>

export interface RosterRetry {
  readonly baseMs?: number
  readonly capMs?: number
}

const RETRY_BASE_MS = 1_000
const RETRY_CAP_MS = 30_000

export function createAgentRoster(
  fetch: (signal: AbortSignal) => Promise<AgentLike[]>,
  timeoutMs = 10_000,
  retry: RosterRetry | false = {},
) {
  const [rows, setRows] = createSignal<readonly AgentLike[]>([])
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<unknown>()
  const lifetime = new AbortController()
  const updates = new Map<string, AgentLike["currentTask"]>()
  const baseMs = retry === false ? 0 : (retry.baseMs ?? RETRY_BASE_MS)
  const capMs = retry === false ? 0 : (retry.capMs ?? RETRY_CAP_MS)
  let pending: Promise<void> | undefined
  let queued = false
  let failures = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  const overlay = (agents: readonly AgentLike[]) =>
    agents.map((agent) => (updates.has(agent.id) ? { ...agent, currentTask: updates.get(agent.id) } : agent))

  const cancelRetry = () => {
    if (retryTimer === undefined) return
    clearTimeout(retryTimer)
    retryTimer = undefined
  }

  onCleanup(() => {
    lifetime.abort()
    cancelRetry()
  })

  const scheduleRetry = () => {
    if (retry === false || lifetime.signal.aborted || retryTimer !== undefined) return
    const delay = Math.min(capMs, baseMs * 2 ** Math.min(failures, 20))
    failures++
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      void read()
    }, delay)
  }

  const read = (): Promise<void> => {
    if (lifetime.signal.aborted) return Promise.resolve()
    if (pending) {
      queued = true
      return pending
    }
    updates.clear()
    setLoading(true)
    pending = withRequestDeadline({ label: "Reading the roster", run: fetch, signal: lifetime.signal, timeoutMs })
      .then(
        (agents) => {
          if (lifetime.signal.aborted) return
          failures = 0
          cancelRetry()
          batch(() => {
            setRows(overlay(agents))
            setError(undefined)
          })
        },
        (failure: unknown) => {
          if (lifetime.signal.aborted) return
          setError(() => failure ?? new Error("The roster request failed"))
          scheduleRetry()
        },
      )
      .finally(() => {
        pending = undefined
        if (lifetime.signal.aborted) return
        setLoading(false)
        if (!queued) return
        queued = false
        return read()
      })
    return pending
  }

  const refetch = (): Promise<void> => {
    failures = 0
    cancelRetry()
    return read()
  }

  const applyTask = (event: AgentTaskEvent) => {
    const currentTask =
      event.type === "agent.coordination.updated"
        ? { title: event.properties.title, task: event.properties.task }
        : undefined
    if (pending) updates.set(event.properties.agent, currentTask)
    const current = untrack(rows)
    const index = current.findIndex((agent) => agent.id === event.properties.agent)
    if (index < 0) return
    const agent = current[index]!
    if (agent.currentTask?.title === currentTask?.title && agent.currentTask?.task === currentTask?.task) return
    const next = current.slice()
    next[index] = { ...agent, currentTask }
    setRows(next)
  }

  void read()
  return { list: rows, loading, error, refetch, applyTask }
}
