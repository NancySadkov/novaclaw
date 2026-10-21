import { createSignal } from "solid-js"
import type { ExpertiseLevel } from "@/context/settings"
import { legibleAppName } from "./app-label"


export interface HomeApp {
  readonly id: string
  readonly title: string
  readonly icon: string
  readonly accent: string
  readonly tile?: string
  readonly tileNeedsFrame?: boolean
  readonly source: "builtin" | "plugin" | "agent"
  readonly open: () => void
  readonly hero?: boolean
  readonly subtitle?: string
  readonly glyphTone?: "light" | "dark"
  readonly minLevel?: ExpertiseLevel
  readonly badge?: () => number | undefined
  readonly stats?: () => readonly HeroStat[]
}

export interface HeroStat {
  readonly id: string
  readonly value: string
  readonly label: string
  readonly tone?: "idle" | "warn"
}

const [apps, setApps] = createSignal<readonly HomeApp[]>([])

export const registeredApps = apps

const RESERVED_IDS = new Set([
  "tasks",
  "chats",
  "files",
  "processes",
  "registry",
  "debug",
  "contacts",
  "search",
  "terminal",
  "trash",
  "help",
  "social",
  "settings",
  "calendar",
  "recipes",
  "projects",
  "models",
])

export const isReservedAppId = (id: string): boolean => RESERVED_IDS.has(id)

export function registerApp(app: HomeApp): void {
  if (isReservedAppId(app.id)) {
    console.warn(`[apps] ignoring registerApp("${app.id}") — that id is reserved by a built-in app`)
    return
  }
  const hero = app.hero ? { ...app, hero: false } : app
  const title = legibleAppName(hero.id, hero.title)
  const safe = title === hero.title ? hero : { ...hero, title }
  setApps((prev) => [...prev.filter((a) => a.id !== safe.id), safe])
}

export function unregisterApp(id: string): void {
  setApps((prev) => prev.filter((a) => a.id !== id))
}
