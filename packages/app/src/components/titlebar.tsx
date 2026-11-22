import { officerSettingsHref } from "@/apps/officer-settings-href"
import { createEffect, createMemo, createSignal, untrack } from "solid-js"
import { createSettledResource } from "@/utils/settled-resource"
import { createStore } from "solid-js/store"
import { useLocation, useNavigate } from "@solidjs/router"
import type { SessionV2Info as Session } from "@novaclaw/sdk/v2/client"
import { KeybindV2 } from "@novaclaw/ui/v2/keybind-v2"
import { TooltipV2 } from "@novaclaw/ui/v2/tooltip-v2"

import { LayoutRoute, useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { useCommand } from "@/context/command"
import { useLanguage } from "@/context/language"
import { useSettings } from "@/context/settings"
import { applyPath, backPath, forwardPath } from "./titlebar-history"
import { TitlebarTabStrip } from "@/components/titlebar-tab-strip"
import { revealTabInStrip } from "@/components/titlebar-tab-gesture"
import { NovaClawWordmark } from "@/components/brand"
import { makeEventListener } from "@solid-primitives/event-listener"
import { createMediaQuery } from "@solid-primitives/media"
import {
  readSessionAgentChatsDetail,
  readSessionTabsRemovedDetail,
  SESSION_AGENT_CHATS_EVENT,
  SESSION_TABS_REMOVED_EVENT,
} from "@/components/titlebar-session-events"
import { useGlobal } from "@/context/global"
import { ServerConnection, useServer } from "@/context/server"
import { tabKey, useTabs, type Tab } from "@/context/tabs"
import {
  officerSettingsDestination,
  officerSettingsTab,
  settingsOfficerID,
  teamChatOfficerID,
} from "./titlebar-officer-settings"

const v2TitlebarHeight = 36
const minTitlebarZoom = 0.25
const windowsControlsBaseWidth = 138

export function Titlebar() {
  const layout = useLayout()
  const platform = usePlatform()
  const command = useCommand()
  const language = useLanguage()
  const settings = useSettings()
  const server = useServer()
  const navigate = useNavigate()
  const location = useLocation()
  const mobile = createMediaQuery("(max-width: 767px)")
  const bottom = createMemo(() => mobile() && settings.general.mobileTitlebarPosition() === "bottom")

  const mac = createMemo(() => platform.platform === "desktop" && platform.os === "macos")
  const windows = createMemo(() => platform.platform === "desktop" && platform.os === "windows")
  const zoom = () => platform.webviewZoom?.() ?? 1
  const titlebarZoom = () => (windows() ? Math.max(zoom(), minTitlebarZoom) : zoom())
  const minHeight = () => {
    const height = v2TitlebarHeight
    if (mac()) return `${height / zoom()}px`
    if (windows()) return `${height / Math.min(titlebarZoom(), 1)}px`
    return undefined
  }
  const windowsControlsWidth = () => `${windowsControlsBaseWidth / Math.max(titlebarZoom(), 1)}px`

  const [history, setHistory] = createStore({
    stack: [] as string[],
    index: 0,
    action: undefined as "back" | "forward" | undefined,
  })

  const path = () => `${location.pathname}${location.search}${location.hash}`

  createEffect(() => {
    const current = path()

    untrack(() => {
      const next = applyPath(history, current)
      if (next === history) return
      setHistory(next)
    })
  })

  const back = () => {
    const next = backPath(history)
    if (!next) return
    setHistory(next.state)
    navigate(next.to)
  }

  const forward = () => {
    const next = forwardPath(history)
    if (!next) return
    setHistory(next.state)
    navigate(next.to)
  }

  command.register(() => [
    {
      id: "common.goBack",
      title: language.t("common.goBack"),
      category: language.t("command.category.view"),
      keybind: "mod+[",
      onSelect: back,
    },
    {
      id: "common.goForward",
      title: language.t("common.goForward"),
      category: language.t("command.category.view"),
      keybind: "mod+]",
      onSelect: forward,
    },
  ])


  return (
    <header
      data-slot="titlebar-v2"
      classList={{
        "shrink-0 relative flex flex-row": true,
        "bg-v2-background-bg-deep overflow-visible": true,
        "order-last": bottom(),
      }}
      style={{
        "min-height": minHeight(),
        "padding-left": mac() && !mobile() ? `${84 / zoom()}px` : 0,
        width: windows() ? `env(titlebar-area-width, calc(100vw - ${windowsControlsWidth()}))` : undefined,
        "max-width": windows() ? `env(titlebar-area-width, calc(100vw - ${windowsControlsWidth()}))` : undefined,
        "align-self": windows() ? "flex-start" : undefined,
      }}
      data-tauri-drag-region
    >
      {/* The legacy (pre-v2) titlebar branch is gone with the legacy shell; this body is
          unconditional now. It stays an IIFE so its local hooks/resources keep their own
          scope instead of colliding with the outer component's bindings. */}
      {(() => {
        const layout = useLayout()
        const global = useGlobal()

        const tabs = useTabs()
        const tabsStore = tabs.store
        const tabsStoreActions = tabs
        const [session] = createSettledResource(
          () => {
            const route = layout.route()
            if (route.type !== "session") return undefined
            const conn = global.servers
              .list()
              .find((item) => ServerConnection.key(item) === (route.server ?? server.key))
            return conn ? { route, sdk: global.ensureServerCtx(conn).sdk } : undefined
          },
          ({ route, sdk }, { signal }): Promise<Session | undefined> =>
            sdk.client.v2.session
              .get({ sessionID: route.sessionId }, { signal })
              .then((x) => x.data?.data),
        )

        const matchRoute = (route: LayoutRoute) => {
          if (route.type === "home") return
          if (route.type === "draft") {
            return tabsStore.find((item) => item.type === "draft" && item.draftID === route.draftID)
          }
          if (route.type === "agent") {
            return tabsStore.find(
              (item) =>
                item.type === "agent" &&
                item.server === (route.server ?? server.key) &&
                item.agent === route.agentID,
            )
          }
          if (route.type === "session") {
            const main = tabsStore.find(
              (item) => item.type === "session" && item.server === route.server && item.sessionId === route.sessionId,
            )
            if (main) return main
            const s = session()
            if (s?.parentID && collapsesIntoParent(s)) {
              const parentID = s.parentID
              const parent = tabsStore.find(
                (item) => item.type === "session" && item.server === route.server && item.sessionId === parentID,
              )
              if (parent) return parent
            }
          }
        }

        const collapsesIntoParent = (s: { type?: string | undefined }) => s.type === "sub-agent"

        const currentTab = () => {
          const officer = settingsOfficerID(location.pathname) ?? teamChatOfficerID(location.pathname)
          if (officer !== undefined) return tabsStore.find((tab) => officerSettingsTab(tab, officer, server.key))
          return matchRoute(layout.route())
        }

        const selectTab = (tab: Tab) => {
          const destination = officerSettingsDestination(location.pathname, location.search, tab)
          if (destination) {
            server.setActive(tab.server)
            tabs.remember(tab)
            navigate(destination)
            return
          }
          tabs.select(tab)
        }

        const seenRoutes = new Set<string>()

        createEffect(() => {
          const route = layout.route()
          if (!tabs.ready()) return
          const tab = currentTab()
          if (tab) {
            tabsStoreActions.clearRemoved()
            tabs.remember(tab)
            return
          }
          if (route.type !== "session" && route.type !== "agent") tabsStoreActions.clearRemoved()

          if (route.type === "agent") {
            const key = route.server ?? server.key
            const existing = tabsStore.find(
              (item) => item.type === "agent" && item.server === key && item.agent === route.agentID,
            )
            if (existing) {
              tabsStoreActions.remember(existing)
              return
            }
            const routeKey = `agent:${key}:${route.agentID}`
            if (seenRoutes.has(routeKey)) return
            seenRoutes.add(routeKey)
            const created = tabsStoreActions.addSessionTab({ server: key, sessionId: "", agent: route.agentID })
            tabsStoreActions.select(created)
            return
          }

          if (route.type === "session") {
            const s = session()
            if (!s) return
            const worker = collapsesIntoParent(s)
            const sessionId = s.id
            const agent = worker ? undefined : s.agent
            const next = {
              server: route.server ?? server.key,
              sessionId,
              agent,
              ...(worker ? { worker: true } : {}),
            }
            if (tabsStoreActions.removedKey() === tabKey({ type: "session", ...next })) return
            const sessionRouteKey = `session:${next.server}:${next.sessionId}`
            if (seenRoutes.has(sessionRouteKey)) return
            seenRoutes.add(sessionRouteKey)
            const tab = tabsStoreActions.addSessionTab(next)
            if (tab.type === "session" && tab.sessionId !== sessionId) tabsStoreActions.select(tab)
          }
        })

        makeEventListener(window, SESSION_TABS_REMOVED_EVENT, (event) => {
          const detail = readSessionTabsRemovedDetail(event)
          if (!detail) return
          tabsStoreActions.removeSessions(detail)
        })

        makeEventListener(window, SESSION_AGENT_CHATS_EVENT, (event) => {
          const detail = readSessionAgentChatsDetail(event)
          if (!detail) return
          tabsStoreActions.followAgentChats(detail.rows)
        })

        const goHome = () => tabs.goHome(currentTab())

        command.register("titlebar-home", () => [
          {
            id: "home.toggle",
            title: language.t("home.title"),
            category: language.t("command.category.view"),
            keybind: "mod+b",
            hidden: true,
            onSelect: goHome,
          },
        ])

        command.register("tabs", () => {
          const current = currentTab()

          return [
            {
              id: `tab.prev`,
              category: "tab",
              title: "",
              keybind: `mod+option+ArrowLeft,ctrl+shift+tab`,
              hidden: true,
              onSelect: () => {
                let index = tabsStore.findIndex((tab) => tab === currentTab())
                if (index === -1) return

                index -= 1
                if (index === -1) index = tabsStore.length - 1

                const next = tabsStore[index]
                if (next) selectTab(next)
              },
            },
            {
              id: `tab.next`,
              category: "tab",
              title: "",
              keybind: `mod+option+ArrowRight,ctrl+tab`,
              hidden: true,
              onSelect: () => {
                let index = tabsStore.findIndex((tab) => tab === currentTab())
                if (index === -1) return

                index += 1
                if (index === tabsStore.length) index = 0

                const next = tabsStore[index]
                if (next) selectTab(next)
              },
            },
          ].filter((v) => v !== undefined)
        })

        const [tabsAreOverflowing, setTabsAreOverflowing] = createSignal(false)

        return (
          <div class="titlebar-content">
            <BrandBadge onOpenHome={goHome} onOpenOfficers={() => navigate("/tasks")} />
            {/* Home lives on the brand badge now (Start-button style) — no separate Home button. */}
            <TitlebarTabStrip
              tabs={tabsStore}
              currentTab={currentTab}
              activeServerKey={server.key}
              forceTruncate={tabsAreOverflowing()}
              onOverflowChange={setTabsAreOverflowing}
              onNavigate={(tab, el) => {
                selectTab(tab)
                revealTabInStrip(el)
              }}
              onReorder={(keys) => tabsStoreActions.reorder(keys)}
              onOpenSettings={(tab, agentID) => {
                server.setActive(tab.server)
                navigate(officerSettingsHref({ agentID }))
              }}
            />
          </div>
        )
      })()}
    </header>
  )
}

function BrandBadge(props: { onOpenHome: () => void; onOpenOfficers: () => void }) {
  const location = useLocation()
  const language = useLanguage()
  const command = useCommand()
  const platform = usePlatform()
  const isHome = () => location.pathname === "/"
  let pointerStart: { x: number; y: number } | undefined
  let dragged = false
  return (
    <TooltipV2
      placement="bottom"
      value={
        <>
          {language.t("home.title")}
          <KeybindV2 keys={command.keybindParts("home.toggle")} variant="neutral" />
        </>
      }
      class="shrink-0"
    >
      <button
        type="button"
        data-component="brand-home-button"
        onPointerDown={(event) => {
          if (platform.platform !== "desktop" || event.pointerType === "touch" || event.button !== 0 || !window.api?.beginWindowDrag) return
          pointerStart = { x: event.screenX, y: event.screenY }
          dragged = false
          event.currentTarget.setPointerCapture(event.pointerId)
          window.api.beginWindowDrag(event.clientX, event.clientY)
        }}
        onPointerMove={(event) => {
          if (!pointerStart) return
          if (!dragged && Math.hypot(event.screenX - pointerStart.x, event.screenY - pointerStart.y) < 4) return
          dragged = true
          window.api?.moveWindowDrag?.()
        }}
        onPointerUp={() => {
          if (!pointerStart) return
          pointerStart = undefined
          window.api?.endWindowDrag?.()
        }}
        onPointerCancel={() => {
          pointerStart = undefined
          dragged = false
          window.api?.endWindowDrag?.()
        }}
        onClick={(event) => {
          if (dragged) {
            dragged = false
            event.preventDefault()
            return
          }
          props.onOpenHome()
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          props.onOpenOfficers()
        }}
        aria-label={language.t("home.title")}
        aria-pressed={isHome()}
        class="flex shrink-0 select-none items-center rounded-md py-0.5 pl-1 pr-1.5 transition-colors hover:bg-v2-background-bg-layer-02 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-border-border-focus)]"
        classList={{ "bg-v2-background-bg-layer-01": isHome() }}
      >
        <NovaClawWordmark showVersion class="text-[13px] leading-none" />
      </button>
    </TooltipV2>
  )
}
