import { createEffect, createSignal, onMount, Suspense, type ParentProps } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { makeEventListener } from "@solid-primitives/event-listener"
import { DebugBar } from "@/components/debug-bar"
import { Titlebar } from "@/components/titlebar"
import { useJumpToAttentionCommand } from "@/apps/jump-to-attention"
import { useSettingsCommand } from "@/components/settings-navigation"
import { useCommand } from "@/context/command"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { useServer } from "@/context/server"
import { useTabs } from "@/context/tabs"
import { setNavigate } from "@/utils/notification-click"
import { ToastRegion } from "@/utils/toast"
import { reportBootPhase } from "@/utils/boot-phase"
import { fetchInstanceDiagnostics } from "@/utils/diagnostic-export"
import {
  collectNewSessionDeepLinks,
  collectOpenProjectDeepLinks,
  deepLinkEvent,
  drainPendingDeepLinks,
} from "./layout/deep-links"

export default function NewLayout(props: ParentProps) {
  const platform = usePlatform()
  const command = useCommand()
  const language = useLanguage()
  const layout = useLayout()
  const navigate = useNavigate()
  const server = useServer()
  const tabs = useTabs()
  setNavigate(navigate)

  const [pendingDeepLinks, setPendingDeepLinks] = createSignal<string[]>([])

  const openDeepLinks = (urls: string[]) => {
    if (!server.isLocal()) return
    const open = (directory: string, prompt?: string) => {
      layout.projects.open(directory)
      server.projects.touch(directory)
      tabs.newDraft({ server: server.key, directory }, prompt)
    }
    for (const directory of collectOpenProjectDeepLinks(urls)) open(directory)
    for (const link of collectNewSessionDeepLinks(urls)) open(link.directory, link.prompt)
  }

  createEffect(() => {
    const urls = pendingDeepLinks()
    if (urls.length === 0 || !tabs.ready()) return
    setPendingDeepLinks([])
    openDeepLinks(urls)
  })

  onMount(() => {
    reportBootPhase("shell-ready")
    const queue = (urls: string[]) => {
      if (urls.length === 0) return
      setPendingDeepLinks((previous) => [...previous, ...urls])
    }
    queue(drainPendingDeepLinks(window))
    makeEventListener(window, deepLinkEvent, ((event: Event) => {
      queue((event as CustomEvent<{ urls: string[] }>).detail?.urls ?? [])
    }) as EventListener)
    if ((window as Window & { __NOVACLAW__?: { recipePackages?: unknown[] } }).__NOVACLAW__?.recipePackages?.length)
      navigate("/recipes")
    makeEventListener(window, "novaclaw:recipe-package", () => navigate("/recipes"))
  })
  useJumpToAttentionCommand()
  useSettingsCommand()
  command.register("shell", () =>
    platform.platform === "desktop" && platform.exportDebugLogs
      ? [
          {
            id: "logs.export",
            title: "Export logs",
            category: language.t("command.category.settings"),
            onSelect: () => {
              const active = server.current
              if (!active) return
              void fetchInstanceDiagnostics(active.http)
                .then((diagnostics) => platform.exportDebugLogs?.(diagnostics))
                .catch((error) => {
                  console.error("instance diagnostics unavailable; exporting desktop records only", error)
                  return platform.exportDebugLogs?.()
                })
            },
          },
        ]
      : [],
  )

  return (
    <div
      class="relative bg-v2-background-bg-deep flex-1 min-h-0 min-w-0 flex flex-col select-none [&_input]:select-text [&_textarea]:select-text [&_[contenteditable]]:select-text"
      style={{
        "padding-top": "env(safe-area-inset-top, 0px)",
        "padding-bottom": "env(safe-area-inset-bottom, 0px)",
      }}
    >
      <Titlebar />
      <main class="flex-1 min-h-0 min-w-0 overflow-x-hidden flex flex-col items-start contain-strict">
        <Suspense
          fallback={
            <div
              role="status"
              class="flex min-h-0 flex-1 self-stretch flex-col items-center justify-center gap-3 text-sm text-v2-text-text-faint"
            >
              <span>
                {language.t("common.loading")}
                {language.t("common.loading.ellipsis")}
              </span>
            </div>
          }
        >
          {props.children}
        </Suspense>
      </main>
      {import.meta.env.DEV && <DebugBar inline />}
      <ToastRegion />
    </div>
  )
}
