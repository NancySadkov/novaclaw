import { createEffect, type Component } from "solid-js"
import type { TranslationKey } from "@/context/language"
import { useSettings } from "@/context/settings"

export type AppThemeId = "nova" | "summer" | "autumn"

export const APP_THEME_PRESETS: { id: AppThemeId; nameKey: TranslationKey; accent: string; bg: string }[] = [
  { id: "nova", nameKey: "settings.appearance.theme.nova", accent: "#d8ab4b", bg: "#12091e" },
  { id: "summer", nameKey: "settings.appearance.theme.summer", accent: "#ff7a59", bg: "#0e2e2b" },
  { id: "autumn", nameKey: "settings.appearance.theme.autumn", accent: "#e8933a", bg: "#2a1519" },
]

const RAW_KEY = "novaclaw-app-theme"

export function applyAppTheme(id: string): void {
  if (typeof document === "undefined") return
  if (id && id !== "nova") document.body.dataset.appTheme = id
  else delete document.body.dataset.appTheme
  try {
    if (id && id !== "nova") localStorage.setItem(RAW_KEY, id)
    else localStorage.removeItem(RAW_KEY)
  } catch {
    // localStorage unavailable — the attribute above still applies for this session.
  }
}

export const AppThemeEffect: Component = () => {
  const settings = useSettings()
  createEffect(() => applyAppTheme(settings.appearance.appTheme()))
  return null
}

export function useAppTheme() {
  const settings = useSettings()
  return {
    current: () => settings.appearance.appTheme(),
    set: (id: AppThemeId) => settings.appearance.setAppTheme(id),
    preview: (id: string) => applyAppTheme(id),
    cancelPreview: () => applyAppTheme(settings.appearance.appTheme()),
  }
}
