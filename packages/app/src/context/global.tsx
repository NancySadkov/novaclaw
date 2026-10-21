import { createSimpleContext } from "@novaclaw/ui/context"
import { createEffect, createMemo, createRoot, onCleanup } from "solid-js"
import { createAgentRoster } from "./agent-roster"
import { createServerProjects, ServerConnection, useServer } from "./server"
import { useServerHealth } from "@/utils/server-health"
import { createServerSdkContext } from "./server-sdk"
import { createServerSyncContext } from "./server-sync"
import { getOwner } from "solid-js/web"
import { QueryClient } from "@tanstack/solid-query"
import type { ServerScope } from "@/utils/server-scope"
import { listAgents } from "@/apps/agent-list"

export const {
  use: useGlobal,
  provider: GlobalProvider,
  context: GlobalContext,
} = createSimpleContext({
  name: "Global",
  init: () => {
    const server = useServer()
    const serverHealth = useServerHealth(
      () => server.list,
      () => true,
    )
    const serverCtxs = new Map<
      ServerConnection.Key,
      { dispose: () => void; serverCtx: ReturnType<typeof createServerCtx>; auth: string }
    >()

    const owner = getOwner()

    const connAuth = (conn: ServerConnection.Any) => `${conn.http.username ?? ""}\0${conn.http.password ?? ""}`

    const ensureServerCtx = (conn: ServerConnection.Any) => {
      const key = ServerConnection.key(conn)
      const existing = serverCtxs.get(key)
      if (existing && existing.auth === connAuth(conn)) return existing.serverCtx
      if (existing) {
        existing.dispose()
        serverCtxs.delete(key)
      }
      const root = createRoot((dispose) => {
        const serverCtx = createServerCtx(conn, server.scope(key), server.projects.forServer(key))
        return { dispose, serverCtx }
      }, owner as any)
      serverCtxs.set(key, { ...root, auth: connAuth(conn) })
      return root.serverCtx
    }

    createEffect(() => {
      for (const [key] of serverCtxs) {
        if (!server.list.find((conn) => ServerConnection.key(conn) === key)) {
          const { dispose } = serverCtxs.get(key)!
          dispose()
          serverCtxs.delete(key)
        }
      }
    })

    return {
      servers: {
        list: () => server.list,
        health: serverHealth,
      },
      ensureServerCtx(conn: ServerConnection.Any) {
        return ensureServerCtx(conn)
      },
    }
  },
})

function createServerCtx(
  conn: ServerConnection.Any,
  scope: ServerScope,
  projects: ReturnType<typeof createServerProjects>,
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        refetchOnReconnect: false,
        refetchOnMount: false,
        refetchOnWindowFocus: false,
        networkMode: "always",
      },
      mutations: {
        networkMode: "always",
      },
    },
  })
  const sdk = createServerSdkContext(conn, scope)
  const sync = createServerSyncContext(sdk, projects)

  onCleanup(() => {
    void queryClient.cancelQueries()
    queryClient.clear()
  })

  const agents = createAgentRoster((signal) => listAgents(sdk.client.v2, signal))
  let lastStreamStatus: string | undefined
  createEffect(() => {
    const status = sdk.streamStatus()
    const previous = lastStreamStatus
    lastStreamStatus = status
    if (status !== "connected" || previous === "connected" || previous === undefined) return
    void agents.refetch()
  })

  const stopAgentTask = sync.onAgentTask(agents.applyTask)
  onCleanup(stopAgentTask)

  function enrich(project: { worktree: string; expanded: boolean; sandboxes?: string[]; id?: string }) {
    const [childStore] = sync.child(project.worktree, { bootstrap: false })
    const metadata = childStore.projectMeta

    const base = { ...metadata, ...project }
    if (childStore.icon) {
      return { ...base, icon: { ...base.icon, override: childStore.icon } }
    }
    return base
  }

  const projectsList = createMemo(() => projects.list().map(enrich))

  const isLocal = ServerConnection.local(conn)

  return {
    queryClient,
    sdk,
    sync,
    agents,
    isLocal,
    projects: {
      ...projects,
      list: projectsList,
    },
  }
}

export type ServerCtx = ReturnType<typeof createServerCtx>
