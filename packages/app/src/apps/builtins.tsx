import { useNavigate } from "@solidjs/router"
import { useDialog } from "@novaclaw/ui/context/dialog"
import { useLanguage } from "@/context/language"
import { useChatsAttention } from "@/apps/chats-attention"
import { systemLoadStats, useSystemLoad } from "@/apps/system-load"
import { useSettingsNavigation } from "@/components/settings-navigation"
import { HelpTour } from "@/pages/home-screen/help-tour"
import { SocialPanel } from "@/pages/home-screen/social-panel"
import { appName, appSubtitle, BUILTIN_APP_LABELS, type BuiltinAppId, type Translate } from "./app-label"
import type { HomeApp } from "./registry"

export function useBuiltinApps(): () => HomeApp[] {
  const navigate = useNavigate()
  const dialog = useDialog()
  const language = useLanguage()
  const openSettings = useSettingsNavigation()
  const chatsAttention = useChatsAttention()
  const systemLoad = useSystemLoad()

  const t: Translate = (key, params) => language.t(key as Parameters<typeof language.t>[0], params)
  const name = (id: BuiltinAppId) => appName(t, id, BUILTIN_APP_LABELS[id].name)
  const sub = (id: BuiltinAppId): string =>
    appSubtitle(t, id, BUILTIN_APP_LABELS[id].subtitle) ?? BUILTIN_APP_LABELS[id].subtitle

  const apps: HomeApp[] = [
    {
      id: "contacts",
      get title() {
        return name("contacts")
      },
      icon: "speech-bubble",
      tile: "/assets/skin/tiles/tasks.png",
      accent: "var(--nc-accent-solid)",
      glyphTone: "dark",
      hero: true,
      get subtitle() {
        return sub("contacts")
      },
      source: "builtin",
      stats: () => systemLoadStats(systemLoad(), language.t),
      open: () => navigate("/tasks"),
      badge: () => chatsAttention().length || undefined,
    },
    {
      id: "models",
      get title() {
        return name("models")
      },
      icon: "cpu",
      tile: "/assets/skin/glyphs/models-generated.png",
      tileNeedsFrame: true,
      accent: "#14b8a6",
      get subtitle() {
        return sub("models")
      },
      source: "builtin",
      open: () => navigate("/models"),
    },
    {
      id: "files",
      get title() {
        return name("files")
      },
      icon: "folder",
      tile: "/assets/skin/glyphs/files-generated.png",
      tileNeedsFrame: true,
      accent: "#3b82f6",
      get subtitle() {
        return sub("files")
      },
      source: "builtin",
      open: () => navigate("/files"),
    },
    {
      id: "projects",
      get title() { return name("projects") },
      get subtitle() { return sub("projects") },
      icon: "checklist",
      tile: "/assets/skin/glyphs/projects-generated.png",
      tileNeedsFrame: true,
      accent: "#9b8acb",
      source: "builtin",
      open: () => navigate("/projects"),
    },
    {
      id: "terminal",
      get title() {
        return name("terminal")
      },
      icon: "terminal",
      tile: "/assets/skin/glyphs/terminal-generated.png",
      tileNeedsFrame: true,
      accent: "#64748b",
      get subtitle() {
        return sub("terminal")
      },
      source: "builtin",
      minLevel: "advanced",
      open: () => navigate("/terminal"),
    },
    {
      id: "debug",
      get title() {
        return name("debug")
      },
      icon: "console",
      tile: "/assets/skin/glyphs/debug-generated.png",
      tileNeedsFrame: true,
      accent: "#a78bfa",
      get subtitle() {
        return sub("debug")
      },
      source: "builtin",
      minLevel: "developer",
      open: () => navigate("/debug"),
    },
    {
      id: "social",
      get title() {
        return name("social")
      },
      icon: "community",
      tile: "/assets/skin/glyphs/swarm-generated.png",
      tileNeedsFrame: true,
      accent: "#7062ae",
      get subtitle() {
        return sub("social")
      },
      source: "builtin",
      open: () => void dialog.show(() => <SocialPanel />),
    },
    {
      id: "help",
      get title() {
        return name("help")
      },
      icon: "help",
      tile: "/assets/skin/glyphs/help-generated.png",
      tileNeedsFrame: true,
      accent: "#6366f1",
      get subtitle() {
        return sub("help")
      },
      source: "builtin",
      open: () => void dialog.show(() => <HelpTour />),
    },
    {
      id: "settings",
      get title() {
        return name("settings")
      },
      icon: "settings-gear",
      tile: "/assets/skin/glyphs/settings-generated.png",
      tileNeedsFrame: true,
      accent: "#8d8fa6",
      get subtitle() {
        return sub("settings")
      },
      source: "builtin",
      open: () => openSettings(),
    },
  ]
  return () => apps
}
