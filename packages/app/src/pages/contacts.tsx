import { officerSettingsHref } from "@/apps/officer-settings-href"
import { createSettledResource } from "@/utils/settled-resource"
import { useNavigate } from "@solidjs/router"
import { ContextMenu } from "@kobalte/core/context-menu"
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import {
  DragDropProvider,
  SortableProvider,
  closestCenter,
  createSortable,
  type DragEvent,
} from "@thisbeyond/solid-dnd"
import { OfficerGroups } from "@/components/officer-groups"
import { AgentV2 } from "@novaclaw/core/agent"
import { OfficerTileSensor } from "@/components/officer-tile-sensor"
import { useConfirm } from "@/components/dialog-confirm"
import { useTabs } from "@/context/tabs"
import { Icon } from "@novaclaw/ui/v2/icon"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { useGlobal } from "@/context/global"
import { useServer } from "@/context/server"
import { useLanguage } from "@/context/language"
import { AppPage } from "@/components/app-page"
import { agentColor } from "@/utils/agent"
import {
  groupRoster,
  groupMembers,
  moveOfficerOrder,
  roster,
  type ContactGroup,
  type ContactView,
} from "@/apps/contacts"
import { listSessions, listUsage, rememberOfficerChat, startChat } from "@/apps/agent-list"
import { planHire } from "@/apps/agent-hire"
import { cloneAgent, isProtectedAgentCloneRefusal } from "@/apps/agent-clone"
import { useServerSync } from "@/context/server-sync"
import { showToast } from "@/utils/toast"
import { failureDescription } from "@/utils/failure-copy"
import { describeFailure } from "@/utils/failure-copy"
import {
  formatRate,
  liveFor,
  ratePerMinute,
  rosterState,
  rosterTask,
  threadRate,
  type RosterLive,
  type SessionLike,
  type UsageMinute,
} from "@/apps/roster-live"
import { compactTokens } from "@/pages/home-session-meta"
import { ServerConnection } from "@/context/server"
import { agentHref } from "@/utils/session-route"
import { AgentPortrait } from "@/components/agent-portrait"
import { useDialog } from "@novaclaw/ui/context/dialog"
import { sessionExecutions, type SessionExecutionInfo } from "@/utils/session-execution-api"
import { formatTokensPerSecond } from "@/utils/token-rate"
import { useChatsAttention } from "@/apps/chats-attention"
import { unseenOfficerSessions } from "@/apps/attention-ids"
import { SessionStatusEvent } from "@novaclaw/schema/session-status-event"


const RATE_WINDOW_MINUTES = 10

const RATE_TICK_MS = 60_000

const [nowTick, setNowTick] = createSignal(Date.now())

function useRateClock() {
  let timer: ReturnType<typeof setInterval> | undefined
  const stop = () => {
    if (timer === undefined) return
    clearInterval(timer)
    timer = undefined
  }
  const start = () => {
    if (timer !== undefined) return
    timer = setInterval(() => setNowTick(Date.now()), RATE_TICK_MS)
  }
  const sync = () => {
    if (typeof document === "undefined" || document.visibilityState === "visible") {
      setNowTick(Date.now())
      start()
    } else stop()
  }
  onMount(() => {
    sync()
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", sync)
  })
  onCleanup(() => {
    stop()
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", sync)
  })
}

export function ContactsPage() {
  const global = useGlobal()
  const server = useServer()
  const language = useLanguage()
  const confirm = useConfirm()
  const tabs = useTabs()
  const unseen = useChatsAttention()
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [acting, setActing] = createSignal(false)
  let cancelledDrag = false
  let suppressOpenUntil = 0
  const [query, setQuery] = createSignal("")
  const [hiring, setHiring] = createSignal(false)
  const [starting, setStarting] = createSignal<string | undefined>()
  const [cloning, setCloning] = createSignal<string | undefined>()
  const [pendingOrder, setPendingOrder] = createSignal<readonly string[] | undefined>()
  const [savingOrder, setSavingOrder] = createSignal(false)
  const [maxOfficersDraft, setMaxOfficersDraft] = createSignal<string | undefined>()
  const [savingMaxOfficers, setSavingMaxOfficers] = createSignal(false)
  const maxOfficersValue = () => maxOfficersDraft() ?? String(sync().data.config?.max_officers ?? 8)
  const saveMaxOfficers = async () => {
    const parsed = Number(maxOfficersValue())
    if (!Number.isSafeInteger(parsed) || parsed < 1) return
    setSavingMaxOfficers(true)
    try {
      await sync().updateConfig({ max_officers: parsed } as never)
      setMaxOfficersDraft(undefined)
    } finally {
      setSavingMaxOfficers(false)
    }
  }
  const navigate = useNavigate()
  const sync = useServerSync()
  useRateClock()

  const conn = createMemo(() => server.current ?? global.servers.list()[0])
  const ctx = createMemo(() => {
    const current = conn()
    return current ? global.ensureServerCtx(current) : undefined
  })

  const agents = () => ctx()?.agents.list()
  const agentsLoading = () => ctx()?.agents.loading() ?? true
  const agentsError = () => ctx()?.agents.error()
  const refetchAgents = () => ctx()?.agents.refetch()
  const [sessions, { refetch: refetchSessions }] = createSettledResource(ctx, (current) =>
    listSessions(current.sdk.client.v2).catch(() => [] as SessionLike[]),
  )
  const usageSource = createMemo(() => {
    const current = ctx()
    const ids = (agents() ?? []).map((row) => row.id)
    if (!current || ids.length === 0) return undefined
    return `${ServerConnection.key(conn()!)}\u0000${ids.join(",")}`
  })
  const [usage] = createSettledResource(usageSource, (source) => {
    const separator = source.indexOf("\u0000")
    const ids = separator < 0 ? [] : source.slice(separator + 1).split(",")
    const current = ctx()
    return current === undefined
      ? Promise.resolve({} as Record<string, readonly UsageMinute[]>)
      : listUsage(current.sdk.client.v2 as never, ids)
  })

  const executionSource = createMemo(() => {
    const current = ctx()
    if (!current) return undefined
    const terminal = Object.entries(current.sync.session.data.session_status)
      .flatMap(([sessionID, status]) =>
        SessionStatusEvent.settled(status) ? [`${sessionID}:${status.type}`] : [],
      )
      .sort()
      .join("|")
    return { current, terminal }
  })
  const [executions] = createSettledResource(executionSource, ({ current }) =>
    sessionExecutions(current.sdk.server.http).catch(() => [] as SessionExecutionInfo[]),
  )
  const executionBySession = createMemo(
    () => new Map((executions() ?? []).map((execution) => [execution.sessionID, execution])),
  )

  const serverKey = createMemo(() => {
    const current = conn()
    return current ? ServerConnection.key(current) : undefined
  })

  const hire = async () => {
    setHiring(true)
    try {
      const plan = planHire({ roster: agents() ?? [], random: Math.random })
      await sync().updateConfig({ agents: { [plan.id]: plan.fragment } } as never)
      openConfig(plan.id)
      refetchAgents()
    } catch (error) {
      showToast({ variant: "error", title: language.t("contacts.hireFailed"), description: failureDescription(error) })
    } finally {
      setHiring(false)
    }
  }

  const cloneColleague = async (agentID: string) => {
    const source = (agents() ?? []).find((row) => row.id === agentID)
    if (source === undefined) return
    setCloning(agentID)
    try {
      const plan = await cloneAgent({
        source,
        roster: agents() ?? [],
        random: Math.random,
        updateConfig: (patch) => sync().updateConfig(patch as never),
      })
      showToast({ variant: "success", title: language.t("agentConfig.clonedTitle", { name: plan.name }) })
      refetchAgents()
    } catch (error) {
      showToast(
        isProtectedAgentCloneRefusal(error)
          ? {
              title: language.t("agentConfig.cloneNovaTitle"),
              description: language.t("agentConfig.cloneNovaDescription"),
            }
          : { variant: "error", title: language.t("agentConfig.cloneFailed"), description: failureDescription(error) },
      )
    } finally {
      setCloning(undefined)
    }
  }

  const actOnColleague = async (view: ContactView, action: "pause" | "retire") => {
    const current = ctx()
    if (!current || acting() || view.id === "owner" || (action === "retire" && !view.removable)) return
    if (
      action === "retire" &&
      !(await confirm({
        title: language.t("agentConfig.retire.confirm.title", { name: view.name }),
        description: language.t("agentConfig.retire.confirm.description"),
        confirmLabel: language.t("agentConfig.retire.confirm.action"),
        destructive: true,
      }))
    )
      return
    setActing(true)
    try {
      if (action === "pause") {
        await sync().updateConfig({ agents: { [view.id]: { disabled: !view.paused } } } as never)
      } else {
        const response = await current.sdk.client.v2.agent.remove({ agentID: view.id })
        if (response.error) throw response.error
        const key = serverKey()
        if (key) tabs.closeAgentTab(key, view.id)
      }
      await refetchAgents()
      await refetchSessions()
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t(action === "pause" ? "agentConfig.pauseFailed" : "agentConfig.retireFailed"),
        description: failureDescription(error),
      })
    } finally {
      setActing(false)
    }
  }

  const startTheirChat = async (agentID: string, name: string) => {
    const current = ctx()
    const key = serverKey()
    if (current === undefined || key === undefined) return
    setStarting(agentID)
    try {
      const id = await startChat(current.sdk.client.v2 as never, { agentID, title: name })
      if (id === undefined) throw new Error("no session id came back")
      rememberOfficerChat(key, agentID, id)
      navigate(agentHref(key, agentID))
    } catch (error) {
      const copy = describeFailure(error, { operation: `start a chat with ${name}`, target: key })
      showToast({
        variant: "error",
        title: copy.headline,
        description: copy.remedy
          ? `${copy.remedy}

${copy.detail}`
          : copy.detail,
      })
    } finally {
      setStarting(undefined)
    }
  }

  const liveSessions = createMemo<readonly SessionLike[]>(() => {
    const merged = new Map<string, SessionLike>()
    for (const row of sessions() ?? []) merged.set(row.id, row)
    const info = sync().session.data.info
    for (const key of Object.keys(info)) {
      const row = info[key]
      if (row) merged.set(row.id, row)
    }
    return [...merged.values()]
  })

  const savedOrder = createMemo<readonly string[]>(() => pendingOrder() ?? sync().data.config?.officer_order ?? [])
  const [viewStore, setViewStore] = createStore({ rows: [] as readonly ContactView[] })
  createEffect(() => setViewStore("rows", reconcile(roster(agents() ?? [], savedOrder()), { key: "id" })))
  const views = () => viewStore.rows
  const [groupStore, setGroupStore] = createStore({ rows: [] as readonly ContactGroup[] })
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set())
  createEffect(() => setGroupStore("rows", reconcile(groupRoster(views(), query()), { key: "id" })))
  const shown = () => groupStore.rows
  createEffect(() => {
    if (!query().trim()) return
    const groups = shown().flatMap((group) => [group, ...groupMembers(group)])
    setExpanded(
      (current) => new Set([...current, ...groups.filter((group) => group.children.length).map((group) => group.id)]),
    )
  })
  const toggleTeam = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const reportingLine = (id: string) => {
    const view = views().find((view) => view.id === id)
    const parent = view && AgentV2.resolveSuperior(id, view.superior, views(), { includePaused: true })
    return parent?.id ?? "nova"
  }
  const teamAttention = (ids: readonly string[]) =>
    ids.filter((id) => unseenOfficerSessions(liveSessions(), id, unseen()).length > 0).length

  const openConfig = (agentID: string) => navigate(officerSettingsHref({ agentID }))

  const persistOrder = async (officerIDs: string[]) => {
    if (savingOrder()) return
    setPendingOrder(officerIDs)
    setSavingOrder(true)
    try {
      await sync().updateConfig({ officer_order: officerIDs }, { refetch: false })
      await sync().refetchConfig()
      setPendingOrder(undefined)
    } catch (error) {
      setPendingOrder(undefined)
      showToast({
        variant: "error",
        title: language.t("contacts.order.failed"),
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSavingOrder(false)
    }
  }

  const officerIDs = () =>
    views()
      .filter((view) => !view.governing && view.id !== "owner")
      .map((view) => view.id)
  const moveByKeyboard = (id: string, direction: -1 | 1) => {
    if (savingOrder() || query().trim()) return
    const ids = officerIDs().filter((candidate) => reportingLine(candidate) === reportingLine(id))
    const at = ids.indexOf(id)
    const target = at + direction
    if (at < 0 || target < 0 || target >= ids.length) return
    const next = moveOfficerOrder(officerIDs(), id, ids[target]!)
    if (next)
      void persistOrder(next).then(() => {
        requestAnimationFrame(() =>
          document.querySelector<HTMLElement>(`[data-contact-id="${CSS.escape(id)}"]`)?.focus(),
        )
      })
  }
  const onDragEnd = (event: DragEvent) => {
    suppressOpenUntil = Date.now() + 300
    if (savingOrder() || cancelledDrag || query().trim()) return
    const { draggable, droppable } = event
    if (!draggable || !droppable || reportingLine(String(draggable.id)) !== reportingLine(String(droppable.id))) return
    const next = moveOfficerOrder(officerIDs(), String(draggable.id), String(droppable.id))
    if (next) void persistOrder(next)
  }

  return (
    <AppPage class="flex flex-col overflow-clip">
      {/* 🔴 **The header is GONE** (owner, 2026-08-27: a *"missing (and unneeded) icon, superfluous
          'Contacts' title and useless and verbose 'Your colleagues…' description"*). Every part of it
          restated something the reader already knew: they opened this app from a tile that names it,
          so the title is an echo, and the sentence under it explained a roster that explains itself
          the moment you look at the rows. The glyph rendered as a blank besides. What the app is for
          belongs on the tile and in Help, not spent on the top of every visit. */}
      <div class="officer-roster-toolbar flex items-center gap-2 border-b border-v2-border-border-base px-4 py-2">
        {/* The user's own half of the CEO's power (owner: "user can create new agents on demand").
            Nova can hire through her tool; this is the same act performed by the person, sharing the
            same naming rule so the roster never reads like a list of people. */}
        <button
          type="button"
          class="shrink-0 rounded-md bg-v2-background-bg-layer-03 px-2.5 py-1.5 text-xs font-medium disabled:opacity-40"
          disabled={hiring() || agentsLoading() || agentsError() !== undefined}
          onClick={() => void hire()}
        >
          {hiring() ? language.t("contacts.hiring") : language.t("contacts.hire")}
        </button>
        <label class="flex shrink-0 items-center gap-1 text-xs text-v2-text-text-muted">
          Max:
          <input
            type="number"
            min="1"
            step="1"
            aria-label="Maximum officers"
            data-action="contacts-max-officers"
            class="w-14 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-1.5 py-1 text-xs"
            disabled={savingMaxOfficers()}
            value={maxOfficersValue()}
            onInput={(event) => setMaxOfficersDraft(event.currentTarget.value)}
            onChange={() => void saveMaxOfficers()}
          />
        </label>
        <TextInputV2
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          placeholder={language.t("contacts.search")}
          aria-label={language.t("contacts.search")}
        />
      </div>

      <div data-slot="officer-roster-scroll" class="min-h-0 flex-1 overflow-y-auto">
        <Show when={(agents()?.length ?? 0) > 0 && agentsError() !== undefined}>
          <div role="status" class="flex items-center gap-2 px-4 py-2 text-sm text-v2-text-text-faint">
            <span>{language.t("contacts.loadFailed")}</span>
            <button type="button" data-action="contacts-retry" onClick={() => refetchAgents()}>
              {language.t("contacts.retry")}
            </button>
          </div>
        </Show>
        <Show
          when={(agents()?.length ?? 0) > 0 || (agentsError() === undefined && !agentsLoading())}
          fallback={
            <div class="px-4 py-6 text-sm text-v2-text-text-faint">
              <p>{agentsError() !== undefined ? language.t("contacts.loadFailed") : language.t("contacts.loading")}</p>
              {/* 🔴 A failure the user can ACT on (owner, 2026-08-28: *"lack of agents … should
                  trigger Novaclaw recovery sequence"*). The page already told the difference between
                  "nobody" and "could not read"; what it did not do was offer a way back, so a roster
                  that failed once stayed failed until the window was reopened. The retry is the same
                  refetch the reconnect engine runs — one recovery path, reachable by hand. */}
              <Show when={agentsError() !== undefined}>
                <button
                  type="button"
                  data-action="contacts-retry"
                  class="mt-3 rounded-md px-2 py-1 ring-1 ring-v2-border-border-base hover:bg-v2-background-bg-layer-02"
                  onClick={() => refetchAgents()}
                >
                  {language.t("contacts.retry")}
                </button>
              </Show>
            </div>
          }
        >
          <Show
            when={shown().length > 0}
            fallback={
              <p class="px-4 py-6 text-sm text-v2-text-text-faint">
                {views().length === 0 ? language.t("contacts.empty") : language.t("contacts.noMatch")}
              </p>
            }
          >
            <DragDropProvider
              onDragStart={() => {
                cancelledDrag = false
              }}
              onDragEnd={onDragEnd}
              collisionDetector={closestCenter}
            >
              <OfficerTileSensor
                disabled={menuOpen() || savingOrder() || !!query().trim()}
                onCancel={() => {
                  cancelledDrag = true
                }}
              />
              <SortableProvider
                ids={views()
                  .filter((view) => !view.governing && view.id !== "owner")
                  .map((view) => view.id)}
              >
                <div class="officer-roster-grid">
                  <OfficerGroups
                    groups={shown()}
                    expanded={expanded()}
                    onToggle={toggleTeam}
                    attention={teamAttention}
                    renderCard={(view) => {
                      const row = {
                        get view() {
                          return view
                        },
                        get sessions() {
                          return liveSessions()
                        },
                        get unseenSessionIDs() {
                          return unseen()
                        },
                        get starting() {
                          return starting() === view.id
                        },
                        onStart: () => void startTheirChat(view.id, view.name),
                        onClone: () => void cloneColleague(view.id),
                        onPause: () => void actOnColleague(view, "pause"),
                        onRetire: () => void actOnColleague(view, "retire"),
                        get busy() {
                          return acting() || cloning() !== undefined
                        },
                        onMenuChange: (open: boolean) => {
                          setMenuOpen(open)
                          suppressOpenUntil = Date.now() + 300
                        },
                        suppressOpen: () => menuOpen() || Date.now() < suppressOpenUntil,
                        get usage() {
                          return usage()?.[view.id] ?? []
                        },
                        get executions() {
                          return executionBySession()
                        },
                        get serverKey() {
                          return serverKey()
                        },
                        get server() {
                          return conn()?.http
                        },
                        onOpen: () => openConfig(view.id),
                      } satisfies ContactRowProps
                      return view.governing || view.id === "owner" ? (
                        <ContactRow {...row} />
                      ) : (
                        <SortableContactRow
                          {...row}
                          saving={savingOrder()}
                          onKeyboardMove={(direction) => moveByKeyboard(view.id, direction)}
                        />
                      )
                    }}
                  />
                </div>
              </SortableProvider>
            </DragDropProvider>
          </Show>
        </Show>
      </div>
    </AppPage>
  )
}

type ContactRowProps = {
  view: ContactView
  sessions: readonly SessionLike[]
  unseenSessionIDs: readonly string[]
  usage: readonly UsageMinute[]
  executions: ReadonlyMap<string, SessionExecutionInfo>
  starting: boolean
  onStart: () => void
  onClone: () => void
  serverKey: ServerConnection.Key | undefined
  server: ServerConnection.HttpBase | undefined
  onOpen: () => void
  onPause: () => void
  onRetire: () => void
  busy: boolean
  onMenuChange: (open: boolean) => void
  suppressOpen: () => boolean
  onKeyboardMove?: (direction: -1 | 1) => void
}

function SortableContactRow(
  props: ContactRowProps & {
    saving: boolean
    onKeyboardMove: (direction: -1 | 1) => void
  },
) {
  // eslint-disable-next-line solid/reactivity -- an officer id is stable for this keyed row's lifetime
  const sortable = createSortable(props.view.id)
  let dragTarget: HTMLDivElement | undefined
  createEffect(() => {
    const target = dragTarget
    if (!target || props.saving) return
    const listeners = Object.entries(sortable.dragActivators).map(
      ([name, listener]) => [name.startsWith("on") ? name.slice(2) : name, listener as EventListener] as const,
    )
    for (const [name, listener] of listeners) target.addEventListener(name, listener)
    onCleanup(() => {
      for (const [name, listener] of listeners) target.removeEventListener(name, listener)
    })
  })
  return (
    <div
      ref={(element) => {
        dragTarget = element
        sortable.ref(element)
      }}
      data-component="contacts-officer-sortable"
      data-officer-id={props.view.id}
      data-dragging={sortable.isActiveDraggable ? "true" : undefined}
      class="officer-sortable"
      style={{ transform: `translate3d(${sortable.transform.x}px, ${sortable.transform.y}px, 0)` }}
    >
      <ContactRow {...props} />
    </div>
  )
}

function ContactRow(props: ContactRowProps) {
  const language = useLanguage()
  const navigate = useNavigate()
  const dialog = useDialog()
  const rowSync = useServerSync()
  const live = createMemo<RosterLive>(() => liveFor(props.sessions, props.view.id))
  const unseenRoots = createMemo(() => unseenOfficerSessions(props.sessions, props.view.id, props.unseenSessionIDs))
  const rate = createMemo(() => ratePerMinute(props.usage, { now: nowTick(), window: RATE_WINDOW_MINUTES }))
  const sessionData = createMemo(() => rowSync().session.data)
  const state = createMemo(() => {
    const sessionID = live().sessionID
    if (sessionID === undefined) return "idle" as const
    return rosterState({
      status: sessionData().session_status[sessionID],
      working: sessionData().session_working(sessionID),
      execution: props.executions.get(sessionID),
    })
  })
  const task = createMemo(() => rosterTask({ currentTask: props.view.currentTask }))
  const taskText = createMemo(
    () => task()?.title ?? (state() === "working" ? language.t("contacts.state.working") : undefined),
  )
  const perSecond = createMemo(() => {
    const sessionID = live().sessionID
    const tps = sessionID
      ? threadRate(props.sessions, sessionID, (id) => sessionData().session_live(id)?.tps)
      : undefined
    return formatTokensPerSecond(tps)
  })
  const chatHref = createMemo(() => (props.serverKey ? agentHref(props.serverKey, props.view.id) : undefined))
  let tile: HTMLDivElement | undefined
  const openChat = () => {
    if (props.suppressOpen() || props.starting) return
    const liveSession = live().sessionID
    if (!liveSession) {
      props.onStart()
      return
    }
    if (props.serverKey)
      rememberOfficerChat(
        props.serverKey,
        props.view.id,
        liveSession,
        props.sessions.find((session) => session.id === liveSession)?.location?.directory,
      )
    const href = chatHref()
    if (href) navigate(href)
    else props.onStart()
  }
  return (
    <ContextMenu onOpenChange={props.onMenuChange}>
      <ContextMenu.Trigger
        ref={tile}
        data-contact-id={props.view.id}
        class="officer-card"
        data-paused={props.view.paused}
        data-governing={props.view.governing}
        style={{ "--officer-accent": agentColor(props.view.id, props.view.color) }}
        role="link"
        tabIndex={0}
        aria-label={props.view.name}
        aria-description={props.onKeyboardMove ? language.t("contacts.order.hint") : undefined}
        onDragStart={(event: Event) => event.preventDefault()}
        onClick={(event: MouseEvent) => {
          if ((event.target as HTMLElement).closest("button")) return
          openChat()
        }}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.target !== event.currentTarget) return
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault()
            const bounds = tile!.getBoundingClientRect()
            tile!.dispatchEvent(
              new MouseEvent("contextmenu", { bubbles: true, clientX: bounds.left + 24, clientY: bounds.top + 32 }),
            )
          } else if (event.altKey && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
            event.preventDefault()
            props.onKeyboardMove?.(event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1)
          } else if (event.key === "Enter" || event.key === " ") {
            event.preventDefault()
            openChat()
          }
        }}
      >
        <div class="officer-card-art">
          <Show when={unseenRoots().length > 0}>
            <span
              data-slot="officer-response-badge"
              title={language.plural("contacts.attention.count", unseenRoots().length)}
            >
              {unseenRoots().length > 9 ? "9+" : unseenRoots().length}
            </span>
          </Show>
          <AgentPortrait
            id={props.view.id}
            name={props.view.name}
            avatar={props.view.avatar}
            background={`color-mix(in srgb, ${agentColor(props.view.id, props.view.color)} 28%, var(--v2-background-bg-layer-02))`}
            class="officer-card-portrait"
          />
          <span class="officer-card-status" data-working={state() === "working"} data-paused={props.view.paused}>
            <i />
            {props.view.paused
              ? language.t(props.view.pausedBySuperior ? "contacts.pausedBySuperior" : "contacts.paused")
              : language.t(`contacts.state.${state()}`)}
          </span>
        </div>
        <div class="officer-card-identity">
          <strong title={props.view.name}>{props.view.name}</strong>
          <span title={props.view.title}>{props.view.title ?? language.t("contacts.noTitle")}</span>
        </div>
        <div class="officer-card-task" title={task()?.body || taskText()}>
          {taskText() ?? language.t("contacts.state.idle")}
        </div>
        <div class="officer-card-stats">
          <span title={language.t("contacts.rateTitle", { window: RATE_WINDOW_MINUTES })}>
            <b>{perSecond() ?? "—"}</b>
            <small>t/s</small>
          </span>
          <span
            title={rate() ? language.t("contacts.rate", { tokens: formatRate(rate()!) }) : language.t("contacts.spend")}
          >
            <b>{compactTokens(live().tokens.generated)}</b>
            <small>tokens</small>
          </span>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content class="officer-context-menu">
          <ContextMenu.Item class="officer-context-item" onSelect={props.onOpen}>
            <Icon name="settings-gear" class="size-4" />
            {language.t("command.category.settings")}
          </ContextMenu.Item>
          <ContextMenu.Item
            class="officer-context-item"
            disabled={props.busy || props.view.id === "owner"}
            title={props.view.pausedBySuperior ? language.t("contacts.pausedBySuperiorHint") : undefined}
            onSelect={props.onPause}
          >
            {language.t(props.view.paused ? "agentConfig.resume" : "agentConfig.pause")}
          </ContextMenu.Item>
          <ContextMenu.Item
            data-action="contacts-clone"
            class="officer-context-item"
            disabled={props.busy || !props.view.removable}
            onSelect={props.onClone}
          >
            {language.t("agentConfig.clone")}
          </ContextMenu.Item>
          <ContextMenu.Separator class="officer-context-separator" />
          <ContextMenu.Item
            class="officer-context-item"
            data-danger
            disabled={props.busy || !props.view.removable}
            onSelect={props.onRetire}
          >
            {language.t("agentConfig.retire")}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  )
}
