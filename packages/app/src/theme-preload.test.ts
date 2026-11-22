import { beforeEach, describe, expect, test } from "bun:test"
import { DEFAULT_THEME_ID, normalizeThemeId } from "@novaclaw/ui/theme/default-theme"

const src = await Bun.file(new URL("../public/oc-theme-preload.js", import.meta.url)).text()

const run = () => Function(src)()

const prefersDark = (dark: boolean) =>
  Object.defineProperty(window, "matchMedia", {
    value: () => ({ matches: dark }) as MediaQueryList,
    configurable: true,
  })

beforeEach(() => {
  document.head.innerHTML = ""
  document.documentElement.removeAttribute("data-theme")
  document.documentElement.removeAttribute("data-color-scheme")
  prefersDark(false)
})

describe("theme preload", () => {
  test("first paint uses the brand default, which resolves to a real theme", () => {
    run()
    expect(normalizeThemeId(document.documentElement.dataset.theme)).toBe(DEFAULT_THEME_ID)
  })

  test("first paint follows the system's light or dark preference", () => {
    run()
    expect(document.documentElement.dataset.colorScheme).toBe("light")
    prefersDark(true)
    run()
    expect(document.documentElement.dataset.colorScheme).toBe("dark")
  })

  test("🔴 it reads nothing from the client's own storage: the saved theme arrives from the home server", () => {
    expect(src).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/)
  })
})
