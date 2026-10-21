import { createQuery } from "@/utils/query"
import { applyOptimistic } from "./optimistic-write"
import { useSearchParams } from "@solidjs/router"
import { type Accessor, createMemo, onCleanup, onMount } from "solid-js"
import { createSettledResource } from "@/utils/settled-resource"
import type { PromptInputControls } from "@/components/prompt-input"
import type { ComposerRemoteChatState } from "@/components/composer"
import * as ConfigProvenance from "./config-provenance"
import { useOfficerMessengerSettings } from "@/components/settings-navigation"
import {
  MessengerApiError,
  messengerAccountChats,
  messengerAccounts,
  messengerBindings,
  messengerCreateBinding,
  messengerDrivers,
  messengerRemoveBinding,
} from "@/utils/messenger-api"
import type { PromptProjectControls } from "@/components/prompt-project-selector"
import { useDirectoryPicker } from "@/components/directory-picker"

import type { ComposerAgentOption } from "@/components/composer/agent-option"
import { useLanguage } from "@/context/language"
import { displayName, errorMessage } from "@/pages/layout/helpers"
import { showToast } from "@/utils/toast"
import { useGlobal } from "@/context/global"
import { useLayout } from "@/context/layout"
import { useLocal } from "@/context/local"
import type { QueryOptionsApi } from "@/context/server-sync"
import { useServerSDK } from "@/context/server-sdk"
import { serverName, ServerConnection, useServer } from "@/context/server"
import { useSDK } from "@/context/sdk"
import { switchFeature, switchType, type SessionFeatureName, type SessionModeName } from "@/utils/fs-api"
import { useSessionView } from "@/pages/session/use-session-view"
import { useTabs } from "@/context/tabs"
import { useProviders } from "@/hooks/use-providers"
import { pathKey } from "@/utils/path-key"

export function createPromptInputController(input: {
  sessionID: Accessor<string | undefined>
  queryOptions: Pick<QueryOptionsApi, "agents" | "providers">
}) {
  const layout = useLayout()
  const language = useLanguage()
  const local = useLocal()
  const providers = useProviders()
  const sdk = useSDK()
  const server = useServer()
  const global = useGlobal()
  const pickDirectory = useDirectoryPicker()
  const sessionView = useSessionView(input.sessionID)
  const view = layout.view(sessionView.sessionKey)
  const agentsQuery = createQuery(() => input.queryOptions.agents(pathKey(sessionView.directory())))
  const rosterCtx = createMemo(() => {
    const conn = server.current
    return conn ? global.ensureServerCtx(conn) : undefined
  })
  const rosterAgents = () => rosterCtx()?.agents.list()
  const rosterOption = createMemo<ComposerAgentOption | undefined>(() => {
    const id = (sessionView.record() as { agent?: string } | undefined)?.agent
    if (!id) return undefined
    const row = (rosterAgents() ?? []).find((agent) => agent.id === id)
    const shortChat = row?.config?.["shortChat"] === true
    const configured = shortChat ? undefined : row?.config?.["directory"]
    const folder = typeof configured === "string" && configured.trim() !== "" ? configured : undefined
    return {
      id,
      name: row?.name?.trim() || id,
      ...(row?.avatar ? { avatar: row.avatar } : {}),
      folder: folder ?? language.t("agentConfig.folderScratch"),
      ownScratch: folder === undefined,
      shortChat,
    }
  })
  const globalProvidersQuery = createQuery(() => input.queryOptions.providers(null))
  const providersQuery = createQuery(() => input.queryOptions.providers(pathKey(sessionView.directory())))

  const optimistic = <T>(input: {
    readonly set: (value: T) => void
    readonly previous: T
    readonly next: T
    readonly write: Promise<unknown>
    readonly control: string
  }) =>
    void applyOptimistic({
      set: input.set,
      previous: input.previous,
      next: input.next,
      write: input.write,
      onReverted: (error) =>
        showToast({
          variant: "error",
          title: language.t("common.requestFailed"),
          description: `${language.t("session.control.reverted", { control: input.control })} (${errorMessage(error, language.t("common.requestFailed"))})`,
        }),
    })

  const featureState = () => {
    const record = sessionView.record() as
      | {
          agent?: string
          quality?: boolean
          affective?: boolean
          thinkingBudget?: boolean
          surgicalEdits?: boolean
          askBeforeChanges?: boolean
          safeMode?: boolean
          contextBudget?: boolean
          shortChat?: boolean
        }
      | undefined
    const officerID = record?.agent ?? local.agent.current()?.name ?? "nova"
    const officerConfig = (rosterAgents() ?? []).find((agent) => agent.id === officerID)?.config as
      | {
          affective?: boolean | { enabled?: boolean }
          quality?: boolean
          qualityConfig?: { enabled?: boolean }
          contextBudget?: boolean
          context?: { enabled?: boolean }
          surgicalEdits?: boolean
          shortChat?: boolean
          kind?: string
        }
      | undefined
    const officerEnabled = (value: boolean | { enabled?: boolean } | undefined) =>
      typeof value === "boolean" ? value : value?.enabled === true
    const draft = local.features.current()
    const override = (feature: SessionFeatureName): boolean | undefined =>
      draft && Object.prototype.hasOwnProperty.call(draft, feature) ? draft[feature] : record?.[feature]
    const resolvedStance = kernelStances()
    const derived = (feature: SessionFeatureName): boolean => {
      switch (feature) {
        case "thinkingBudget":
          return true
        case "contextBudget":
          return officerConfig?.contextBudget ?? officerConfig?.context?.enabled ?? true
        case "quality":
          return officerConfig?.quality ?? officerConfig?.qualityConfig?.enabled ?? false
        case "affective":
          return officerEnabled(officerConfig?.affective)
        case "surgicalEdits":
          return officerConfig?.surgicalEdits === true
        case "shortChat":
          return officerConfig?.kind === "chat" || officerConfig?.shortChat === true
        default:
          return false
      }
    }
    const stance = (feature: SessionFeatureName) =>
      ConfigProvenance.switchStance({
        own: override(feature),
        kernel: resolvedStance[feature],
        baseline: derived(feature),
      })
    const overrides: Record<SessionFeatureName, boolean | undefined> = {
      quality: override("quality"),
      affective: override("affective"),
      thinkingBudget: override("thinkingBudget"),
      surgicalEdits: override("surgicalEdits"),
      askBeforeChanges: override("askBeforeChanges"),
      safeMode: override("safeMode"),
      contextBudget: override("contextBudget"),
      shortChat: override("shortChat"),
    }
    const current: Record<SessionFeatureName, boolean> = {
      quality: stance("quality"),
      affective: stance("affective"),
      thinkingBudget: stance("thinkingBudget"),
      surgicalEdits: stance("surgicalEdits"),
      askBeforeChanges: stance("askBeforeChanges"),
      safeMode: stance("safeMode"),
      contextBudget: stance("contextBudget"),
      shortChat: stance("shortChat"),
    }
    return { current, overrides }
  }

  const serverSDK = useServerSDK()
  const openMessengerSettings = useOfficerMessengerSettings(
    () => (sessionView.record() as { agent?: string } | undefined)?.agent ?? "nova",
  )
  const messengerServer = () => serverSDK().server.http

  const sessionAgent = () => {
    const value = (sessionView.record() as { agent?: unknown } | undefined)?.agent
    return typeof value === "string" && value !== "" ? value : undefined
  }

  const [resolvedConfig, resolvedConfigRes] = createSettledResource(
    () => input.sessionID(),
    async (sessionID: string) => {
      const response = await sdk().client.v2.session.config({ sessionID })
      if (response.error) throw response.error
      return response.data?.data
    },
  )

  const isDraft = () => input.sessionID() === undefined
  const featureOrigins = createMemo(() => ConfigProvenance.featureOrigins(resolvedConfig()))
  const kernelStances = () => ConfigProvenance.resolvedStances(resolvedConfig())
  const [remoteDrivers] = createSettledResource(() => messengerServer(), messengerDrivers)
  const [remoteAccounts, remoteAccountsRes] = createSettledResource(
    () => [messengerServer(), (sessionView.record() as { agent?: string } | undefined)?.agent ?? "nova"] as const,
    ([http, agentID]) => messengerAccounts(http, agentID),
  )
  const [remoteBindings, remoteBindingsRes] = createSettledResource(() => messengerServer(), messengerBindings)
  onMount(() => {
    const unsub = serverSDK().event.listen((e) => {
      if ((e.details.type as string).startsWith("messenger.")) {
        void remoteAccountsRes.refetch()
        void remoteBindingsRes.refetch()
      }
    })
    onCleanup(unsub)
  })
  const remoteDriverName = (driverID: string) =>
    (remoteDrivers() ?? []).find((d) => d.id === driverID)?.name ?? driverID
  const remoteFail = (error: unknown) =>
    showToast({
      variant: "error",
      title: language.t("prompt.remote.toast.failed"),
      description: error instanceof Error ? error.message : String(error),
    })
  const remoteAvailability = (): "ready" | "loading" | "failed" => {
    if (remoteAccounts.failed || remoteBindings.failed) return "failed"
    if (remoteAccounts.loading || remoteBindings.loading) return "loading"
    return "ready"
  }
  const remoteCurrent = (): ComposerRemoteChatState => {
    const id = input.sessionID()
    const accountRows = remoteAccounts() ?? []
    const bindingRows = remoteBindings() ?? []
    const row = id === undefined ? undefined : bindingRows.find((entry) => entry.binding.sessionID === id)
    const account = row === undefined ? undefined : accountRows.find((a) => a.account.id === row.binding.accountID)
    return {
      availability: remoteAvailability(),
      bindable: id !== undefined,
      accounts: accountRows
        .filter((entry) => entry.account.enabled)
        .map((entry) => ({
          id: entry.account.id,
          label: entry.account.label,
          driverName: remoteDriverName(entry.account.driverID),
          state: entry.status.state,
        })),
      binding:
        row === undefined
          ? undefined
          : {
              id: row.binding.id,
              driverName: remoteDriverName(account?.account.driverID ?? row.binding.accountID),
              chatTitle: row.chatTitle ?? row.binding.chatID,
              trust: row.binding.trust,
              accountState: account?.status.state ?? "disabled",
            },
      loadChats: (accountID) =>
        messengerAccountChats(messengerServer(), accountID).catch((error: unknown) => ({
          ok: false,
          chats: [],
          reason: error instanceof Error ? error.message : String(error),
        })),
      connect: async (connectInput) => {
        const sessionID = input.sessionID()
        if (sessionID === undefined) return "failed"
        try {
          await messengerCreateBinding(messengerServer(), { ...connectInput, sessionID })
          void remoteBindingsRes.refetch()
          return "ok"
        } catch (error) {
          if (
            error instanceof MessengerApiError &&
            error.kind === "messenger_chat_bound" &&
            connectInput.steal !== true
          )
            return "bound"
          remoteFail(error)
          return "failed"
        }
      },
      disconnect: async () => {
        const current = input.sessionID()
        const bound =
          current === undefined
            ? undefined
            : (remoteBindings() ?? []).find((entry) => entry.binding.sessionID === current)
        if (bound === undefined) return
        try {
          await messengerRemoveBinding(messengerServer(), bound.binding.id)
          void remoteBindingsRes.refetch()
        } catch (error) {
          remoteFail(error)
        }
      },
      openSettings: openMessengerSettings,
    }
  }

  const modeCurrent = (): SessionModeName => {
    const record = (sessionView.record() as { type?: string } | undefined)?.type
    const fromRecord =
      record === "interactive" || record === "goal-oriented" ? record : undefined
    return local.mode.current() ?? fromRecord ?? "interactive"
  }

  return createMemo<PromptInputControls>(() => ({
    agents: {
      current: sessionAgent() ?? local.agent.current()?.name,
    },
    model: {
      selection: local.model,
      loading: agentsQuery.isLoading || providersQuery.isLoading || globalProvidersQuery.isLoading,
    },
    agent: {
      visible: !!input.sessionID(),
      option: rosterOption(),
    },
    features: {
      current: featureState().current,
      override: featureState().overrides,
      origin: featureOrigins(),
      set: (feature, enabled) => {
        const previousFeatures = local.features.current()
        const id = input.sessionID()
        const conn = server.current
        const directory = sessionView.directory()
        if (!id || !conn || !directory) {
          local.features.set({ ...previousFeatures, [feature]: enabled })
          return
        }
        optimistic({
          set: local.features.set,
          previous: previousFeatures,
          next: { ...previousFeatures, [feature]: enabled },
          write: switchFeature(conn.http, { directory, sessionID: id, feature, enabled }).then(
            () => void resolvedConfigRes.refetch(),
          ),
          control: feature,
        })
      },
      inherit: (feature) => {
        const beforeReset = local.features.current()
        const id = input.sessionID()
        const conn = server.current
        const directory = sessionView.directory()
        if (!id || !conn || !directory) {
          local.features.set({ ...beforeReset, [feature]: undefined })
          return
        }
        optimistic({
          set: local.features.set,
          previous: beforeReset,
          next: { ...beforeReset, [feature]: undefined },
          write: switchFeature(conn.http, { directory, sessionID: id, feature, enabled: null }).then(
            () => void resolvedConfigRes.refetch(),
          ),
          control: feature,
        })
      },
    },
    remote: remoteCurrent(),
    mode: {
      current: modeCurrent(),
      set: (value) => {
        const previousMode = local.mode.current()
        const id = input.sessionID()
        const conn = server.current
        const directory = sessionView.directory()
        if (!id || !conn || !directory) local.mode.set(value)
        else
          optimistic({
            set: local.mode.set,
            previous: previousMode,
            next: value,
            write: switchType(conn.http, { directory, sessionID: id, type: value }),
            control: language.t("prompt.mode.control"),
          })
      },
    },
    session: {
      id: input.sessionID(),
      reviewPanel: view.reviewPanel,
    },
  }))
}

export function createPromptProjectControls() {
  const layout = useLayout()
  const server = useServer()
  const serverSDK = useServerSDK()
  const sdk = useSDK()
  const tabs = useTabs()
  const global = useGlobal()
  const pickDirectory = useDirectoryPicker()
  const [search] = useSearchParams<{ draftId?: string }>()
  const projectServer = () => serverSDK().server
  const projectServerCtx = createMemo(() => global.ensureServerCtx(projectServer()))
  const projects = createMemo(() => {
    if (server.list.length <= 1) {
      return search.draftId ? projectServerCtx().projects.list() : layout.projects.list()
    }
    return server.list.flatMap((conn) => {
      const item = { key: ServerConnection.key(conn), name: serverName(conn) }
      return global
        .ensureServerCtx(conn)
        .projects.list()
        .map((project) => ({ ...project, server: item }))
    })
  })
  const selectProject = (worktree: string, serverKey?: string) => {
    const conn = serverKey ? server.list.find((conn) => ServerConnection.key(conn) === serverKey) : projectServer()
    if (!conn) return
    const target = global.ensureServerCtx(conn)
    target.projects.open(worktree)
    target.projects.touch(worktree)
    const draftID = search.draftId
    if (draftID) {
      tabs.updateDraft(draftID, { server: ServerConnection.key(conn), directory: worktree })
      return
    }
    tabs.newDraft({ server: ServerConnection.key(conn), directory: worktree })
  }

  const addProject = (title: string, serverKey?: string) => {
    const conn = serverKey ? server.list.find((conn) => ServerConnection.key(conn) === serverKey) : projectServer()
    if (!conn) return
    pickDirectory({
      server: conn,
      title,
      onSelect: (result) => {
        const directory = Array.isArray(result) ? result[0] : result
        if (directory) selectProject(directory, serverKey)
      },
    })
  }

  return createMemo<PromptProjectControls>(() => ({
    available: projects(),
    directory: sdk().directory,
    server: server.list.length > 1 ? ServerConnection.key(projectServer()) : undefined,
    select: selectProject,
    add: addProject,
  }))
}
