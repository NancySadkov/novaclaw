import { dict as en } from "@/i18n/en"


export type AppLabelField = "name" | "subtitle"

export type Translate = (key: string, params?: Record<string, string | number | boolean>) => string

export const appLabelKey = (id: string, field: AppLabelField) => `home.app.${id}.${field}`

const SHIPPED: ReadonlySet<string> = new Set(Object.keys(en))

export const hasAppLabel = (id: string, field: AppLabelField): boolean => SHIPPED.has(appLabelKey(id, field))

const KEY_SHAPED = /^[a-z][a-z0-9]*(?:\.[a-z0-9_-]*){2,}$/

export function nameFromId(id: string): string {
  const words = id.replace(/[-_]+/g, " ").trim()
  if (words === "") return "App"
  return words[0]!.toUpperCase() + words.slice(1)
}

export function legibleAppName(id: string, supplied: string | undefined): string {
  const value = (supplied ?? "").trim()
  return value !== "" && !KEY_SHAPED.test(value) ? value : nameFromId(id)
}

function shipped(t: Translate, id: string, field: AppLabelField): string | undefined {
  if (!hasAppLabel(id, field)) return undefined
  const value = t(appLabelKey(id, field))
  return typeof value === "string" && value.trim() !== "" ? value : undefined
}

export function appName(t: Translate, id: string, supplied?: string): string {
  return legibleAppName(id, shipped(t, id, "name") ?? supplied)
}

export function appSubtitle(t: Translate, id: string, supplied?: string): string | undefined {
  const value = shipped(t, id, "subtitle") ?? supplied?.trim()
  return value !== undefined && value !== "" ? value : undefined
}

export const BUILTIN_APP_LABELS = {
  contacts: {
    name: "Contacts",
    subtitle: "The colleagues this NovaClaw employs, and what each one remembers",
  },
  projects: { name: "Projects", subtitle: "Objectives, plans and the officers bringing them to life" },
  files: { name: "Files", subtitle: "Browse folders and ask AI to work on them" },
  terminal: { name: "Terminal", subtitle: "A shell, for when you want one" },
  debug: { name: "Debug", subtitle: "Connection, error log, sessions — under the hood" },
  models: { name: "Models", subtitle: "Add, enable and tune the models this instance can run" },
  social: { name: "Swarm", subtitle: "Connect your Nova to other instances across the DHT swarm" },
  help: { name: "Help", subtitle: "A short tour of what NovaClaw can do" },
  settings: { name: "Settings", subtitle: "Providers, models, servers, recovery" },
} as const satisfies Record<string, { readonly name: string; readonly subtitle: string }>

export type BuiltinAppId = keyof typeof BUILTIN_APP_LABELS
