import { createEffect, createMemo } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { manifestRoutePath } from "@novaclaw/core/app-route"
import { isIconName } from "@novaclaw/ui/v2/icon"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { ServerConnection, useServer } from "@/context/server"
import { useTabs } from "@/context/tabs"
import { appName, appSubtitle, type Translate } from "./app-label"
import { unshadowedManifests } from "./manifest-shadow"
import { loadPersistedApps, persistedManifests, type AppManifest } from "./persisted"
import type { HomeApp } from "./registry"
import { scopedDirectory } from "@/utils/routing-directory"


const DEFAULT_ICON = "square-arrow-top-right"
const DEFAULT_ACCENT = "#38bdf8"

export function useManifestApps(): () => HomeApp[] {
  const navigate = useNavigate()
  const global = useGlobal()
  const language = useLanguage()
  const platform = usePlatform()
  const server = useServer()
  const tabs = useTabs()
  const conn = createMemo(() => server.current ?? global.servers.list()[0])

  const t: Translate = (key, params) => language.t(key as Parameters<typeof language.t>[0], params)

  createEffect(() => {
    const c = conn()
    if (c) void loadPersistedApps(c.http, ServerConnection.key(c))
  })

  const open = (manifest: AppManifest) => {
    if (manifest.open.type === "route") {
      const route = manifestRoutePath(manifest.open.value)
      if (!route) {
        console.warn(`[apps] ignoring unavailable manifest route id "${manifest.open.value}"`)
        return
      }
      return navigate(route)
    }
    if (manifest.open.type === "url") return platform.openLink(manifest.open.value)
    const c = conn()
    if (!c) return
    const ctx = global.ensureServerCtx(c)
    const directory = scopedDirectory(ctx.sync.data.path)
    if (!directory) return
    tabs.newDraft({ server: ServerConnection.key(c), directory }, manifest.open.value)
  }

  return () =>
    unshadowedManifests(persistedManifests(conn() ? ServerConnection.key(conn()!) : undefined)).map(
      (manifest): HomeApp => {
        const subtitle = appSubtitle(t, manifest.id, manifest.subtitle)
        const icon = manifest.icon && isIconName(manifest.icon) ? manifest.icon : undefined
        return {
          id: manifest.id,
          title: appName(t, manifest.id, manifest.title),
          icon: icon ?? DEFAULT_ICON,
          accent: manifest.accent || DEFAULT_ACCENT,
          ...(icon || manifest.accent ? {} : { tile: "/assets/skin/tiles/generic_app.png" }),
          ...(subtitle ? { subtitle } : {}),
          source: manifest.source ?? "agent",
          open: () => open(manifest),
        }
      },
    )
}
