import type { Config, NovaclawClient, Path, V2Event } from "@novaclaw/sdk/v2/client"
import type { AgentTaskEvent } from "./agent-roster"
import { showToast } from "@/utils/toast"
import { getFilename } from "@novaclaw/core/util/path"
import { type Accessor, batch, createMemo, getOwner, onCleanup, onMount, untrack } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { useLanguage } from "@/context/language"
import type { InitError } from "../pages/error"
import { ServerSDK } from "./server-sdk"
import { notifySessionAgentChats, notifySessionTabsRemoved } from "@/components/titlebar-session-events"
import {
  bootstrapDirectory,
  bootstrapGlobal,
  clearProviderRev,
  globalReady,
  isCancelledError,
  loadAgentsQuery,
  loadGlobalConfigQuery,
  loadPathQuery,
  loadProvidersQuery,
} from "./global-sync/bootstrap"
import { loadPersistedApps } from "@/apps/persisted"
import { mergeSession } from "./global-sync/bootstrap"
import { createChildStoreManager } from "./global-sync/child-store"
import { applyDirectoryEvent, applyGlobalEvent } from "./global-sync/event-reducer"
import { estimateRootSessionTotal, loadRootSessionsWithFallback } from "./global-sync/session-load"
import { trimSessions } from "./global-sync/session-trim"
import type { ProjectMeta } from "./global-sync/types"
import { SESSION_RECENT_LIMIT } from "./global-sync/types"
import { formatServerError } from "@/utils/server-errors"
import { queryOptions, useMutation, useQuery, useQueryClient } from "@/utils/query"
import { createInstanceRecovery } from "./global-sync/instance-recovery"
import { createRefreshQueue } from "./global-sync/queue"
import { directoryKey } from "./global-sync/utils"
import { PathKey } from "@/utils/path-key"
import { createDirSyncContext } from "./directory-sync"
import { createSimpleContext } from "@novaclaw/ui/context"
import { createConfigRemover } from "@/utils/config-remove"
import { NormalizedProviderListResponse } from "@novaclaw/session-ui/context"
import { createRefCountMap } from "@/utils/refcount"
import { useGlobal } from "./global"
import { type createServerProjects, ServerConnection, useServer } from "./server"
import { retry } from "@novaclaw/core/util/retry"
import type { ServerScope } from "@/utils/server-scope"
import { persisted } from "@/utils/persist"
import { toggleMcp } from "./global-sync/mcp"
import { createServerSession } from "./server-session"
import { createNativeMessageStore } from "./global-sync/message-v2-store"
import { withRequestDeadline } from "@/utils/request-deadline"
import { afterFirstPaint } from "@/utils/after-first-paint"

type GlobalStore = {
  ready: boolean
  error?: InitError
  path: Path
  provider: NormalizedProviderListResponse
  config: Config
  reload: undefined | "pending"
}

export const loadMcpQuery = (scope: ServerScope, directory: string, sdk: NovaclawClient) =>
  queryOptions({
    queryKey: [scope, directory, "mcp"] as const,
    queryFn: ({ signal }) => sdk.mcp.status(undefined, { signal }).then((r) => r.data ?? {}),
  })

function makeQueryOptionsApi(
  scope: ServerScope,
  serverSDK: () => NovaclawClient,
  sdkFor: (dir: PathKey) => NovaclawClient,
) {
  return {
    globalConfig: () => loadGlobalConfigQuery(scope, serverSDK()),
    providers: (directory: PathKey | null) =>
      loadProvidersQuery(scope, directory, directory === null ? serverSDK() : sdkFor(directory)),
    path: (directory: PathKey | null) =>
      loadPathQuery(scope, directory, directory === null ? serverSDK() : sdkFor(directory)),
    agents: (directory: PathKey) => loadAgentsQuery(scope, directory, sdkFor(directory)),
    mcp: (directory: PathKey) => loadMcpQuery(scope, directory, sdkFor(directory)),
    sessions: (directory: PathKey) => ({ queryKey: [scope, directory, "loadSessions"] as const }),
  }
}
export type QueryOptionsApi = ReturnType<typeof makeQueryOptionsApi>

export type ConfigUpdateOptions = {
  readonly onAccepted?: () => void
  readonly refetch?: boolean
}

export function settleConfigUpdate(options: ConfigUpdateOptions, refetch: () => void) {
  options.onAccepted?.()
  if (options.refetch !== false) refetch()
}

export function createServerSyncContextInner(serverSDK: ServerSDK, projects: ReturnType<typeof createServerProjects>) {
  const language = useLanguage()
  const owner = getOwner()
  if (!owner) throw new Error("ServerSync must be created within owner")
  const lifetime = new AbortController()
  let closed = false

  const sdkCache = new Map<string, NovaclawClient>()
  const booting = new Map<string, Promise<void>>()
  const sessionLoads = new Map<string, Promise<void>>()
  const sessionMeta = new Map<string, { limit: number }>()

  const sdkFor = (directory: string) => {
    const key = directoryKey(directory)
    const cached = sdkCache.get(key)
    if (cached) return cached
    const sdk = serverSDK.createClient({
      directory,
      throwOnError: true,
    })
    sdkCache.set(key, sdk)
    return sdk
  }

  const queryOptionsApi = makeQueryOptionsApi(serverSDK.scope, () => serverSDK.client, sdkFor)

  const configQuery = useQuery(() => queryOptionsApi.globalConfig())
  const providerQuery = useQuery(() => queryOptionsApi.providers(null))
  const pathQuery = useQuery(() => queryOptionsApi.path(null))

  const initial: GlobalStore = {
    get ready() {
      return globalReady({ pending: bootstrap.isPending, error: initial.error })
    },
    get path() {
      const EMPTY = { state: "", config: "", data: "", roots: [], worktree: "", directory: "", home: "" }
      if (pathQuery.isLoading) return EMPTY
      return pathQuery.data ?? EMPTY
    },
    get provider() {
      const EMPTY = { all: new Map(), models: new Map(), connected: [], default: {} }
      if (providerQuery.isLoading) return EMPTY
      return providerQuery.data ?? EMPTY
    },
    get config() {
      if (configQuery.isLoading) return {}
      return configQuery.data ?? {}
    },
    get reload() {
      return updateConfigMutation.isPending ? "pending" : undefined
    },
  }
  const [globalStore, setGlobalStore] = createStore<GlobalStore>(initial)

  const queryClient = useQueryClient()

  let bootedAt = 0
  let cancelEventStart: (() => void) | undefined

  onCleanup(() => cancelEventStart?.())

  const setBootStore = setGlobalStore

  const bootstrap = useQuery(() => ({
    queryKey: [serverSDK.scope, "bootstrap"],
    queryFn: async () => {
      await bootstrapGlobal({
        serverSDK: serverSDK.client,
        scope: serverSDK.scope,
        requestFailedTitle: language.t("common.requestFailed"),
        translate: language.t,
        formatMoreCount: (count) => language.t("common.moreCountSuffix", { count }),
        setGlobalStore: setBootStore,
        queryClient,
      })
      bootedAt = Date.now()
      return bootedAt
    },
  }))

  const set = ((...input: unknown[]) => {
    return (setGlobalStore as (...args: unknown[]) => unknown)(...input)
  }) as typeof setGlobalStore

  const paused = () => untrack(() => globalStore.reload) !== undefined

  const queue = createRefreshQueue({
    paused,
    key: directoryKey,
    bootstrapInstance,
  })

  const session = createServerSession(serverSDK.client)

  const recovery = createInstanceRecovery()
  recovery.register("session.tags", () => session.loadTags())
  recovery.register("session.presence", () => session.loadPresence())
  recovery.register("apps.persisted", () =>
    loadPersistedApps(serverSDK.server.http, ServerConnection.key(serverSDK.server)),
  )
  const sweepAndReport = () => {
    void recovery.sweep().then(() => {
      const failed = recovery.failures()
      if (!failed.length) return
      showToast({
        variant: "error",
        title: language.t("app.instance.refreshFailed"),
        description: failed.map((failure) => failure.name).join(", "),
      })
    })
  }
  sweepAndReport()
  const nativeMessages = createNativeMessageStore(serverSDK.client)
  const unregisterMessageRecovery = serverSDK.reconnectRecovery.register((signal) =>
    nativeMessages.reconcileAll(signal),
  )
  const agentTaskListeners = new Set<(event: AgentTaskEvent) => void>()

  const children = createChildStoreManager({
    owner,
    scope: serverSDK.scope,
    persist: persisted,
    isBooting: (directory) => booting.has(directory),
    isLoadingSessions: (directory) => sessionLoads.has(directory),
    onBootstrap: (directory) => {
      void bootstrapInstance(directory)
    },
    onMcp: (directory, setStore) => {
      if (closed) return
      void retry(() =>
        sdkFor(directory)
          .command.list()
          .then((x) => setStore("command", x.data ?? [])),
      ).catch((err) => {
        showToast({
          variant: "error",
          title: language.t("toast.project.reloadFailed.title", { project: getFilename(directory) }),
          description: formatServerError(err, language.t),
        })
      })
    },
    onDispose: (directory) => {
      const key = directoryKey(directory)
      queue.clear(key)
      sessionMeta.delete(key)
      sdkCache.delete(key)
      clearProviderRev(serverSDK.scope, key)
    },
    translate: language.t,
    queryOptions: queryOptionsApi,
  })

  async function loadSessions(directory: string, options?: { limit?: number }) {
    if (closed) return
    const key = directoryKey(directory)
    const pending = sessionLoads.get(key)
    if (pending) {
      await pending
      if (closed) return
      return loadSessions(directory, options)
    }

    children.pin(key)
    const [store, setStore] = children.child(directory, { bootstrap: false })
    const meta = sessionMeta.get(key)
    const retainedLimit = Math.max(store.limit, options?.limit ?? 0, meta?.limit ?? 0)
    if (meta && meta.limit >= retainedLimit) {
      const next = trimSessions(store.session, { limit: retainedLimit })
      if (next.length !== store.session.length) {
        setStore("session", reconcile(next, { key: "id" }))
      }
      children.unpin(key)
      return
    }

    const limit = Math.max(retainedLimit + SESSION_RECENT_LIMIT, SESSION_RECENT_LIMIT)
    const promise = queryClient
      .fetchQuery({
        ...queryOptionsApi.sessions(key),
        queryFn: ({ signal }) =>
          loadRootSessionsWithFallback({
            directory,
            limit,
            signal,
            list: (query, options) =>
              serverSDK.client.v2.session
                .list(query, options)
                .then((r) => ({ data: r.data?.data ? [...r.data.data] : undefined })),
          })
            .then((x) => {
              if (closed || lifetime.signal.aborted) return
              const nonArchived = (x.data ?? [])
                .filter((s) => !!s?.id)
                .filter((s) => !s.time?.archived)
                .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
              const limit = Math.max(store.limit, options?.limit ?? 0, sessionMeta.get(key)?.limit ?? 0)
              const childSessions = store.session.filter((s) => !!s.parentID)
              const next = trimSessions([...nonArchived, ...childSessions], { limit })
              batch(() => {
                next.forEach(session.remember)
                setStore(
                  "sessionTotal",
                  estimateRootSessionTotal({
                    count: nonArchived.length,
                    limit: x.limit,
                    limited: x.limited,
                  }),
                )
                setStore("session", reconcile(next, { key: "id" }))
              })
              sessionMeta.set(key, { limit })
            })
            .catch((err) => {
              if (isCancelledError(err)) return
              console.error("Failed to load sessions", err)
              const project = getFilename(directory)
              showToast({
                variant: "error",
                title: language.t("toast.session.listFailed.title", { project }),
                description: formatServerError(err, language.t),
              })
            })
            .then(() => null),
      })
      .then(() => {})

    sessionLoads.set(key, promise)
    void promise.finally(() => {
      sessionLoads.delete(key)
      children.unpin(key)
    })
    return promise
  }

  async function loadChildSessions(directory: string, options?: { limit?: number }) {
    if (closed) return
    const key = directoryKey(directory)
    children.pin(key)
    try {
      const [, setStore] = children.child(directory, { bootstrap: false })
      const response = await withRequestDeadline({
        label: "Loading child sessions",
        signal: lifetime.signal,
        run: (signal) => serverSDK.client.v2.session.list({ directory, limit: options?.limit ?? 200 }, { signal }),
      })
      const result = { data: response.data?.data ? [...response.data.data] : undefined }
      if (closed || lifetime.signal.aborted) return
      const nonRoot = (result.data ?? []).filter((s) => !!s?.id && !!s.parentID && !s.time?.archived)
      if (nonRoot.length) {
        batch(() => {
          nonRoot.forEach((s) => mergeSession(setStore, s))
          nonRoot.forEach(session.remember)
        })
      }
    } catch {
      // Non-fatal: the roots list already rendered; children fill in on the next live event.
    } finally {
      children.unpin(key)
    }
  }

  async function bootstrapInstance(directory: string) {
    if (closed) return
    const key = directoryKey(directory)
    if (!key) return
    const pending = booting.get(key)
    if (pending) return pending

    children.pin(key)
    const promise = Promise.resolve().then(async () => {
      if (closed || lifetime.signal.aborted) return
      const child = children.ensureChild(directory)
      const cache = children.vcsCache.get(key)
      if (!cache) return
      const sdk = sdkFor(directory)
      await bootstrapDirectory({
        directory,
        scope: serverSDK.scope,
        mcp: children.mcp(key),
        global: {
          config: globalStore.config,
          path: globalStore.path,
          provider: globalStore.provider,
        },
        sdk,
        store: child[0],
        setStore: child[1],
        vcsCache: cache,
        loadSessions,
        translate: language.t,
        queryClient,
        session,
        onDirectoryMissing: (missing) => projects.close(missing),
        signal: lifetime.signal,
      })
    })

    booting.set(key, promise)
    void promise.finally(() => {
      booting.delete(key)
      children.unpin(key)
    })
    return promise
  }

  const unsub = serverSDK.event.listen((e) => {
    if (closed) return
    const directory = e.name
    const key = directoryKey(directory)
    const event = e.details
    const recent = Date.now() - bootedAt < 1500

    session.apply(event)
    const type = event.type as string

    if ((event.type as string) === "session.deleted") {
      const deleted = (event as { properties?: { info?: { id?: string; location?: { directory?: string } } } })
        .properties?.info
      if (deleted?.id) {
        notifySessionTabsRemoved({
          server: ServerConnection.key(serverSDK.server),
          directory: deleted.location?.directory ?? directory,
          sessionIDs: [deleted.id],
        })
      }
    }

    const rawEvent = event as { type: string; properties?: unknown }
    nativeMessages.apply({ type: rawEvent.type, data: rawEvent.properties } as unknown as V2Event)

    if ((event.type as string) === "app.registered")
      void loadPersistedApps(serverSDK.server.http, ServerConnection.key(serverSDK.server))

    if ((event.type as string) === "catalog.updated" || (event.type as string) === "server.connected") {
      void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[2] === "providers" })
    }

    if (event.type === "agent.coordination.updated" || event.type === "agent.coordination.removed") {
      for (const listener of agentTaskListeners) listener(event)
    }

    if (directory === "global") {
      applyGlobalEvent({
        event,
        refresh: () => {
          if (recent) return
          void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === serverSDK.scope })
        },
      })
      if ((event.type as string) === "server.connected" || (event.type as string) === "global.disposed") {
        if (recent) return
        sweepAndReport()
        for (const directory of Object.keys(children.children)) {
          queue.push(directory)
        }
      }
      return
    }

    if ((event.type as string) === "session.next.moved") {
      for (const entry of Object.values(children.children)) {
        if (!entry) continue
        const [moveStore, moveSetStore] = entry
        applyDirectoryEvent({
          event,
          directory: moveStore.path.directory,
          store: moveStore,
          setStore: moveSetStore,
          push: queue.push,
        })
      }
      return
    }

    let existing = children.children[key]
    if (!existing) {
      if (!key || (type !== "session.created" && type !== "session.updated" && type !== "session.deleted")) return
      existing = children.ensureChild(directory)
    }
    children.mark(key)
    if (type === "session.created" || type === "session.updated" || type === "session.deleted")
      notifySessionAgentChats({
        server: ServerConnection.key(serverSDK.server),
        rows: Object.values(session.data.info).flatMap((info) =>
          info
            ? [
                {
                  id: info.id,
                  ...(info.agent === undefined ? {} : { agent: info.agent }),
                  ...(info.parentID === undefined ? {} : { parentID: info.parentID }),
                  archived: info.time.archived !== undefined,
                },
              ]
            : [],
        ),
      })
    const [store, setStore] = existing
    applyDirectoryEvent({
      event,
      directory,
      store,
      setStore,
      push: queue.push,
      retainedLimit: sessionMeta.get(key)?.limit,
      sessionContent: false,
      vcsCache: children.vcsCache.get(key),
    })
  })

  onCleanup(() => {
    closed = true
    lifetime.abort()
    unregisterMessageRecovery()
    unsub()
    queue.dispose()
    void queryClient.cancelQueries({ predicate: (query) => query.queryKey[0] === serverSDK.scope })
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] === serverSDK.scope })
    children.disposeAll()
  })

  onMount(() => {
    cancelEventStart = afterFirstPaint(() => {
      void serverSDK.event.start()
    })
  })

  const projectApi = {
    loadSessions,
    loadChildSessions,
    meta(directory: string, patch: ProjectMeta) {
      children.projectMeta(directory, patch)
    },
    icon(directory: string, value: string | undefined) {
      children.projectIcon(directory, value)
    },
  }

  const updateConfigMutation = useMutation(() => ({
    mutationFn: (input: {
      config: Config
      onAccepted?: () => void
      refetch?: boolean
    }) => serverSDK.client.global.config.update({ configInfo: input.config }),
    onSuccess: (_response, input) => {
      settleConfigUpdate(input, () => void bootstrap.refetch())
      queryClient.invalidateQueries({ queryKey: [serverSDK.scope, null, "providers"] })
      queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] === serverSDK.scope && query.queryKey[2] === "providers",
      })
    },
  }))

  return {
    data: globalStore,
    scope: serverSDK.scope,
    set,
    get ready() {
      return globalStore.ready
    },
    get error() {
      return globalStore.error
    },
    child: children.child,
    peek: children.peek,
    disableMcp: children.disableMcp,
    queryOptions: queryOptionsApi,
    updateConfig: (config: Config, options?: ConfigUpdateOptions) =>
      updateConfigMutation.mutateAsync({ config, ...options }),
    removeConfig: createConfigRemover({
      current: () => globalStore.config,
      remove: (paths) => serverSDK.client.v2.config.remove({ configRemoveRequest: { paths } }),
      refresh: () => configQuery.refetch(),
    }),
    refetchConfig: () => configQuery.refetch(),
    refetchProviders: async () => {
      const result = await providerQuery.refetch()
      if (result.isError) throw result.error
      return result.data
    },
    project: projectApi,
    session,
    nativeMessages,
    onAgentTask(listener: (event: AgentTaskEvent) => void) {
      agentTaskListeners.add(listener)
      return () => agentTaskListeners.delete(listener)
    },
    mcp: {
      toggle: async (directory: string, name: string) => {
        const key = directoryKey(directory)
        const sdk = sdkFor(key)
        const status = children.child(key, { bootstrap: false })[0].mcp[name].status
        await toggleMcp({
          status,
          connect: async () => {
            await sdk.mcp.connect({ name })
          },
          disconnect: async () => {
            await sdk.mcp.disconnect({ name })
          },
          authenticate: async () => {
            await sdk.mcp.auth.authenticate({ name })
          },
          refresh: async () => {
            await queryClient.refetchQueries(queryOptionsApi.mcp(key))
          },
        })
      },
    },
  }
}

export function createServerSyncContext(serverSDK: ServerSDK, projects: ReturnType<typeof createServerProjects>) {
  const inner = createServerSyncContextInner(serverSDK, projects)
  return Object.assign(inner, {
    ensureDirSyncContext: createRefCountMap(
      (dir) => createDirSyncContext(dir, inner),
      (dir) => inner.disableMcp(dir),
      directoryKey,
    ),
  })
}

export type ServerSync = ReturnType<typeof createServerSyncContext>

export const {
  use: useServerSync,
  provider: ServerSyncProvider,
  context: ServerSyncContext,
} = createSimpleContext({
  name: "ServerSync",
  init: (props: { server?: Accessor<ServerConnection.Any | undefined> }) => {
    const global = useGlobal()
    const language = useLanguage()
    const server = useServer()

    return createMemo<ServerSync>(() => {
      const conn = props.server?.() ?? server.current
      if (!conn) throw new Error(language.t("error.serverSDK.noServerAvailable"))
      return global.ensureServerCtx(conn).sync
    })
  },
})

export function useQueryOptions() {
  const sync = useServerSync()
  return createMemo(() => sync().queryOptions)
}
