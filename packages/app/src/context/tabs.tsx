import { createSimpleContext } from "@novaclaw/ui/context"
import { createStore, produce } from "solid-js/store"
import { Persist, persisted, removePersisted, draftPersistedKeys } from "@/utils/persist"
import { ServerConnection, useServer } from "./server"
import { createEffect, createSignal, getOwner, onCleanup, startTransition } from "solid-js"
import { useLocation, useNavigate, useParams } from "@solidjs/router"
import { usePlatform } from "./platform"
import { uuid } from "@/utils/uuid"
import { SessionTabsRemovedDetail } from "@/components/titlebar-session-events"
import { agentHref, sessionHref } from "@/utils/session-route"
import { createTabMemory } from "./tab-memory"
import { findAgentTab } from "./tab-agent"
import { appendRecentTab, retainRecentTabs } from "./tab-retention"

export type SessionTab = {
  type: "session"
  server: ServerConnection.Key
  sessionId: string
  agent?: string
  worker?: boolean
}

export type AgentTab = {
  type: "agent"
  server: ServerConnection.Key
  agent: string
}

export type DraftTab = {
  type: "draft"
  draftID: string
  server: ServerConnection.Key
  directory: string
  worktree?: string
}

export type Tab = SessionTab | DraftTab | AgentTab

type RecentTab = {
  key?: string
  keys?: string[]
}

const RECENT_LIMIT = 24

export const draftHref = (draftID: string) => `/new-session?draftId=${encodeURIComponent(draftID)}`

export const tabHref = (tab: Tab) =>
  tab.type === "draft"
    ? draftHref(tab.draftID)
    : tab.type === "agent"
      ? agentHref(tab.server, tab.agent)
      : sessionHref(tab.server, tab.sessionId)

export const tabKey = (tab: Tab) =>
  tab.type === "draft"
    ? `draft:${tab.draftID}`
    : tab.type === "agent"
      ? `agent:${tab.server}\n${tab.agent}`
      : `${tab.server}\n${tabHref(tab)}`

export const {
  use: useTabs,
  provider: TabsProvider,
  context: TabsContext,
} = createSimpleContext({
  name: "Tabs",
  gate: false,
  init: () => {
    const server = useServer()
    const platform = usePlatform()
    const fallback = server.key
    const [store, setStore, _, ready] = persisted(
      {
        ...Persist.global("tabs"),
        migrate: (value: unknown) => {
          if (!Array.isArray(value)) return value
          return value.map((tab) => {
            if (!tab || typeof tab !== "object") return tab
            const withServer = "server" in tab ? tab : { ...tab, server: fallback }
            const candidate = withServer as { type?: string; agent?: string; worker?: boolean; server?: unknown }
            if (candidate.type === "session" && candidate.agent !== undefined && candidate.worker !== true) {
              return { type: "agent", server: candidate.server, agent: candidate.agent }
            }
            return withServer
          })
        },
      },
      createStore<Tab[]>([]),
    )
    const [recent, setRecent, , recentReady] = persisted(Persist.global("tabs.recent"), createStore<RecentTab>({}))

    const params = useParams()
    const navigate = useNavigate()
    const location = useLocation()
    const memory = createTabMemory(getOwner())

    let recentWrite = 0
    let recentValue: string | undefined

    const recentKey = () => (recentWrite ? recentValue : recent.key)

    const promote = (keys: readonly string[] | undefined, key: string | undefined) =>
      key === undefined
        ? [...(keys ?? [])]
        : [key, ...(keys ?? []).filter((item) => item !== key)].slice(0, RECENT_LIMIT)

    const setRecentKey = (key: string | undefined) => {
      const write = ++recentWrite
      recentValue = key
      const apply = () => {
        setRecent("key", key)
        if (key !== undefined) setRecent("keys", promote(recent.keys, key))
      }
      if (recentReady()) {
        apply()
        return
      }
      void recentReady.promise?.then(() => {
        if (write === recentWrite) apply()
      })
    }

    const removeDraftPersisted = (draftID: string) => {
      for (const key of draftPersistedKeys()) removePersisted(Persist.draft(draftID, key), platform)
    }

    const forgetTab = (tab: Tab) => {
      memory.remove(tabKey(tab))
      if (tab.type === "draft") removeDraftPersisted(tab.draftID)
    }

    onCleanup(memory.dispose)

    createEffect(() => {
      if (!ready() || !recentReady()) return
      const servers = new Set(server.list.map(ServerConnection.key))
      const connected = store.filter((tab) => servers.has(tab.server))
      const next = retainRecentTabs(connected, recent.keys ?? [], tabKey)
      if (next.length !== store.length) {
        for (const tab of store) if (!next.includes(tab)) forgetTab(tab)
        setStore(() => next)
      }
      if (recent.key && !next.some((tab) => tabKey(tab) === recent.key)) setRecentKey(undefined)
    })

    const navigateTab = (tab: Tab) => {
      const href = tabHref(tab)
      setRecentKey(tabKey(tab))
      navigate(href)
    }

    const [removedKey, setRemovedKey] = createSignal<string | undefined>(undefined)

    const removeTab = (index: number, stay = false) => {
      const tab = store[index]
      if (!tab) return
      const key = tabKey(tab)
      if (!stay) setRemovedKey(key)
      const nextTab = store[index + 1] ?? store[index - 1]
      void startTransition(() => {
        setStore(
          produce((tabs) => {
            tabs.splice(index, 1)
          }),
        )
        if (recent.key === key) setRecentKey(nextTab && tabKey(nextTab))
        if (stay) return
        if (nextTab) navigateTab(nextTab)
        else navigate("/")
      })
      forgetTab(tab)
    }

    const agentTab = (server: ServerConnection.Key, agent: string | undefined, exceptSession?: string) =>
      findAgentTab(store, server, agent, exceptSession)

    const learnAgent = (sessionId: string, server: ServerConnection.Key, agent: string) => {
      setStore(
        produce((tabs) => {
          const tab = tabs.find(
            (item) => item.type === "session" && item.server === server && item.sessionId === sessionId,
          )
          if (tab?.type === "session" && tab.agent === undefined) tab.agent = agent
        }),
      )
    }

    const actions = {
      addSessionTab: (tab: Omit<SessionTab, "type">) => {
        if (tab.agent !== undefined && tab.worker !== true) {
          const held = store.find(
            (item): item is AgentTab => item.type === "agent" && item.server === tab.server && item.agent === tab.agent,
          )
          if (held) return held
          const legacy = store.findIndex(
            (item) =>
              item.type === "session" && item.server === tab.server && item.worker !== true && item.agent === tab.agent,
          )
          const created: AgentTab = { type: "agent", server: tab.server, agent: tab.agent }
          if (legacy >= 0) {
            void startTransition(() => {
              setStore(
                produce((tabs) => {
                  const current = tabs[legacy!]
                  if (current) tabs[legacy!] = created
                }),
              )
            })
            return created
          }
          void startTransition(() => {
            let evicted: Tab[] = []
            setStore(
              produce((tabs) => {
                if (tabs.some((item) => tabKey(item) === tabKey(created))) return
                const bounded = appendRecentTab(tabs, created, promote(recent.keys, recentKey()), tabKey)
                evicted = bounded.evicted
                tabs.splice(0, tabs.length, ...bounded.tabs)
              }),
            )
            for (const item of evicted) forgetTab(item)
          })
          return created
        }
        const next = { type: "session" as const, ...tab }
        const existing = store.find((item) => tabKey(item) === tabKey(next))
        if (existing) {
          if (next.agent !== undefined) learnAgent(next.sessionId, next.server, next.agent)
          if (existing.type === "session" && next.worker === true && existing.worker !== true) {
            setStore(
              produce((tabs) => {
                const current = tabs.find(
                  (item) => item.type === "session" && item.server === next.server && item.sessionId === next.sessionId,
                )
                if (current?.type === "session") current.worker = true
              }),
            )
            return { ...existing, worker: true }
          }
          return existing
        }
        const open = next.worker === true ? -1 : agentTab(next.server, next.agent)
        if (open >= 0) {
          const held = store[open]!
          if (held.type === "session" && held.sessionId !== next.sessionId) {
            void startTransition(() => {
              setStore(
                produce((tabs) => {
                  const target = tabs[open]
                  if (target?.type === "session") target.sessionId = next.sessionId
                }),
              )
            })
            return { ...held, sessionId: next.sessionId }
          }
          return held
        }
        void startTransition(() => {
          let evicted: Tab[] = []
          setStore(
            produce((tabs) => {
              if (tabs.some((item) => tabKey(item) === tabKey(next))) return
              if (
                next.worker !== true &&
                next.agent !== undefined &&
                tabs.some((item) => item.type === "session" && item.server === next.server && item.agent === next.agent)
              )
                return
              const bounded = appendRecentTab(tabs, next, promote(recent.keys, recentKey()), tabKey)
              evicted = bounded.evicted
              tabs.splice(0, tabs.length, ...bounded.tabs)
            }),
          )
          for (const tab of evicted) forgetTab(tab)
        })
        return next
      },
      noteSessionAgent: (server: ServerConnection.Key, sessionId: string, agent: string | undefined) => {
        if (agent === undefined) return
        const index = store.findIndex(
          (tab) => tab.type === "session" && tab.server === server && tab.sessionId === sessionId,
        )
        const tab = store[index]
        if (!tab || tab.type !== "session") return
        if (tab.worker === true) return
        const keeperIndex = store.findIndex(
          (item): item is AgentTab => item.type === "agent" && item.server === server && item.agent === agent,
        )
        if (keeperIndex >= 0 && keeperIndex !== index) {
          const keeper = store[keeperIndex]!
          const watching = recentKey() === tabKey(tab) || location.pathname === tabHref(tab)
          removeTab(index)
          if (watching) navigateTab(keeper)
          return
        }
        if (tab.agent === agent) return
        void startTransition(() => {
          setStore(
            produce((tabs) => {
              const current = tabs[index]
              if (current?.type === "session") tabs[index] = { type: "agent", server, agent }
            }),
          )
        })
      },
      reorder(keys: string[]) {
        setStore(
          produce((tabs) => {
            const byKey = new Map(tabs.map((tab) => [tabKey(tab), tab]))
            const next = keys.map((key) => byKey.get(key)).filter((tab): tab is Tab => !!tab)
            if (next.length !== tabs.length) return
            tabs.splice(0, tabs.length, ...next)
          }),
        )
      },
      draft(draftID: string) {
        const tab = store.find((item) => item.type === "draft" && item.draftID === draftID)
        if (!tab || tab.type !== "draft") throw new Error(`Draft not found: ${draftID}`)
        return tab
      },
      newDraft(draft: Omit<DraftTab, "type" | "draftID">, prompt?: string) {
        const draftID = uuid()
        const next = { type: "draft" as const, draftID, ...draft }
        void startTransition(() => {
          let evicted: Tab[] = []
          setStore(
            produce((tabs) => {
              const bounded = appendRecentTab(tabs, next, promote(recent.keys, recentKey()), tabKey)
              evicted = bounded.evicted
              tabs.splice(0, tabs.length, ...bounded.tabs)
            }),
          )
          for (const tab of evicted) forgetTab(tab)
          navigate(prompt ? `${draftHref(draftID)}&prompt=${encodeURIComponent(prompt)}` : draftHref(draftID))
        })
      },
      updateDraft(draftID: string, draft: Partial<Omit<DraftTab, "type" | "draftID">>) {
        void startTransition(() => {
          setStore(
            (tab) => tab.type === "draft" && tab.draftID === draftID,
            produce((tab) => Object.assign(tab, draft)),
          )
        })
      },
      promoteDraft(draftID: string, session: Omit<SessionTab, "type">) {
        const active = location.pathname === "/new-session" && location.query.draftId === draftID
        const next = { type: "session" as const, ...session }
        const sameChat = store.findIndex(
          (item) => item.type === "session" && item.server === next.server && item.sessionId === next.sessionId,
        )
        const index = sameChat >= 0 ? sameChat : findAgentTab(store, next.server, next.agent)
        const duplicate = store[index]
        if (duplicate) {
          void startTransition(() => {
            setStore(
              produce((tabs) => {
                const index = tabs.findIndex((tab) => tab.type === "draft" && tab.draftID === draftID)
                if (index !== -1) tabs.splice(index, 1)
              }),
            )
            if (active || recent.key === `draft:${draftID}`) navigateTab(duplicate)
          })
          memory.remove(`draft:${draftID}`)
          removeDraftPersisted(draftID)
          return
        }
        void startTransition(() => {
          setStore(
            produce((tabs) => {
              const index = tabs.findIndex((tab) => tab.type === "draft" && tab.draftID === draftID)
              if (index !== -1) tabs[index] = next
            }),
          )
          if (recent.key === `draft:${draftID}`) setRecentKey(tabKey(next))
          if (active) navigateTab(next)
        })
        memory.remove(`draft:${draftID}`)
        removeDraftPersisted(draftID)
      },
      removedKey,
      clearRemoved: () => setRemovedKey(undefined),
      closeSessionTab: (server: ServerConnection.Key, sessionId: string) => {
        const index = store.findIndex(
          (tab) => tab.type === "session" && tab.server === server && tab.sessionId === sessionId,
        )
        if (index >= 0) removeTab(index)
      },
      closeAgentTab: (server: ServerConnection.Key, agent: string): boolean => {
        const owns = (tab: Tab) =>
          tab.server === server && (tab.type === "agent" || tab.type === "session") && tab.agent === agent
        if (!store.some(owns)) return false
        for (let index = store.length - 1; index >= 0; index--) if (owns(store[index]!)) removeTab(index)
        return true
      },
      removeSessionTab(input: Omit<SessionTab, "type">) {
        const index = store.findIndex(
          (tab) => tab.type === "session" && tab.server === input.server && tab.sessionId === input.sessionId,
        )
        if (index !== -1) removeTab(index, true)
      },
      removeServer(key: ServerConnection.Key) {
        const drafts = store.flatMap((tab) => (tab.type === "draft" && tab.server === key ? [tab.draftID] : []))
        const removed = store.filter((tab) => tab.server === key).map(tabKey)
        setStore((tabs) => tabs.filter((tab) => tab.server !== key))
        for (const key of removed) memory.remove(key)
        if (recent.key && removed.includes(recent.key)) setRecentKey(undefined)
        for (const draftID of drafts) removeDraftPersisted(draftID)
        if (server.key === key) navigate("/")
      },
      followAgentChats: (rows: ReadonlyArray<{ id: string; agent?: string; parentID?: string; archived: boolean }>) => {
        const live = new Map<string, string>()
        for (const row of rows)
          if (!row.archived && row.parentID === undefined && row.agent) live.set(row.agent, row.id)
        const archived = new Set(rows.filter((row) => row.archived).map((row) => row.id))
        const moves: Array<{ from: string; to: string }> = []
        for (const tab of store) {
          if (tab.type !== "session" || tab.server !== server.key) continue
          if (!tab.agent || !archived.has(tab.sessionId)) continue
          const successor = live.get(tab.agent)
          if (successor && successor !== tab.sessionId) moves.push({ from: tab.sessionId, to: successor })
        }
        if (moves.length === 0) return
        const active = params.id
        void startTransition(() => {
          setStore(
            produce((tabs) => {
              for (const move of moves) {
                const tab = tabs.find((item) => item.type === "session" && item.sessionId === move.from)
                if (tab?.type === "session") tab.sessionId = move.to
              }
            }),
          )
          const followed = moves.find((move) => move.from === active)
          if (followed) {
            const tab = store.find((item) => item.type === "session" && item.sessionId === followed.to)
            if (tab) navigateTab(tab)
          }
        })
      },
      removeSessions: (input: SessionTabsRemovedDetail) => {
        const targetServer = input.server ?? server.key
        const removed = store
          .filter(
            (tab) => tab.type === "session" && tab.server === targetServer && input.sessionIDs.includes(tab.sessionId),
          )
          .map(tabKey)
        void startTransition(() => {
          setStore(
            produce((tabs) => {
              const sessionIDs = new Set(input.sessionIDs)
              const currentHref =
                targetServer === server.key && params.dir && params.id
                  ? tabHref({
                      type: "session",
                      server: targetServer,
                      sessionId: params.id,
                    })
                  : undefined
              const currentIndex = currentHref
                ? tabs.findIndex(
                    (tab) => tab.type === "session" && tab.server === targetServer && tabHref(tab) === currentHref,
                  )
                : -1
              const currentTab = tabs[currentIndex]
              const removedCurrent =
                currentTab?.type === "session" &&
                currentTab.server === targetServer &&
                sessionIDs.has(currentTab.sessionId)

              for (let i = tabs.length - 1; i >= 0; i--) {
                const tab = tabs[i]
                if (!tab || tab.type !== "session") continue
                if (tab.server !== targetServer) continue
                if (!sessionIDs.has(tab.sessionId)) continue
                tabs.splice(i, 1)
              }

              if (!removedCurrent) return
              const nextTab =
                tabs.slice(currentIndex).find((tab) => tab.type === "session") ??
                tabs.slice(0, currentIndex).findLast((tab) => tab.type === "session")
              if (nextTab) navigateTab(nextTab)
              else navigate("/")
            }),
          )
          if (recent.key && removed.includes(recent.key)) setRecentKey(undefined)
        })
        for (const key of removed) memory.remove(key)
      },
      select: navigateTab,
      remember(tab: Tab) {
        const key = tabKey(tab)
        if (recentKey() !== key) setRecentKey(key)
      },
      goHome(current?: Tab) {
        if (location.pathname === "/") return
        if (current) setRecentKey(tabKey(current))
        navigate("/")
      },
      state<T>(tab: Tab, name: string, init: () => T, identity?: string) {
        return memory.ensure(tabKey(tab), name, init, identity)
      },
    }

    return { ...actions, store, ready, recentReady }
  },
})
