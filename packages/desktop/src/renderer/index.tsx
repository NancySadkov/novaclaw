
import { startupServerKey } from "./startup-server"
import {
  ACCEPTED_FILE_EXTENSIONS,
  AppBaseProviders,
  AppInterface,
  StartupScreen,
  useStartupScreen,
  handleNotificationClick,
  loadLocaleDict,
  normalizeLocale,
  type Locale,
  type Platform,
  PlatformProvider,
  ServerConnection,
  useCommand,
} from "@novaclaw/app"
import type { AsyncStorage } from "@solid-primitives/storage"
import { MemoryRouter } from "@solidjs/router"
import { createEffect, createMemo, createResource, onCleanup, onMount, Show } from "solid-js"
import { render } from "solid-js/web"
import pkg from "../../package.json"
import { reportBootPhase, setBootPhaseReporter } from "@novaclaw/app/utils/boot-phase"
import { initI18n, t } from "./i18n"
import { initializationData, initializationReady } from "./initialization"
import { setPinchZoomEnabled, webviewZoom } from "./webview-zoom"
import { createServerStorage, type ServerStorage } from "@novaclaw/app/utils/server-storage"

const SETTINGS_SCOPE = "novaclaw.settings.dat"
const PINCH_ZOOM_KEY = "pinchZoomEnabled"
import "./styles.css"
import { useTheme } from "@novaclaw/ui/theme/context"

const root = document.getElementById("root")
if (import.meta.env.DEV && !(root instanceof HTMLElement)) {
  throw new Error(t("error.dev.rootNotFound"))
}


const deepLinkEvent = "novaclaw:deep-link"

const emitDeepLinks = (urls: string[]) => {
  if (urls.length === 0) return
  window.__NOVACLAW__ ??= {}
  const pending = window.__NOVACLAW__.deepLinks ?? []
  window.__NOVACLAW__.deepLinks = [...pending, ...urls]
  window.dispatchEvent(new CustomEvent(deepLinkEvent, { detail: { urls } }))
}

const listenForDeepLinks = () => {
  void window.api.consumeInitialDeepLinks().then((urls) => emitDeepLinks(urls))
  return window.api.onDeepLink((urls) => emitDeepLinks(urls))
}

const emitRecipePackages = (packages: { name: string; bytes: Uint8Array }[]) => {
  if (packages.length === 0) return
  window.__NOVACLAW__ ??= {}
  window.__NOVACLAW__.recipePackages = [...(window.__NOVACLAW__.recipePackages ?? []), ...packages]
  for (const item of packages) window.dispatchEvent(new CustomEvent("novaclaw:recipe-package", { detail: item }))
}

const listenForRecipePackages = () => {
  void window.api.consumeInitialRecipePackages().then(emitRecipePackages)
  return window.api.onRecipePackage(emitRecipePackages)
}

const createPlatform = (storage: ServerStorage): Platform => {
  const attachmentPaths = new WeakMap<File, string>()
  const os = (() => {
    const ua = navigator.userAgent
    if (ua.includes("Mac")) return "macos"
    if (ua.includes("Windows")) return "windows"
    if (ua.includes("Linux")) return "linux"
    return undefined
  })()

  return {
    platform: "desktop",
    os,
    version: pkg.version,

    async openDirectoryPickerDialog(opts) {
      return window.api.openDirectoryPicker({
        multiple: opts?.multiple ?? false,
        title: opts?.title ?? t("desktop.dialog.chooseFolder"),
      })
    },

    async openAttachmentPickerDialog(opts, onFile) {
      const result = await window.api.openFilePicker({
        multiple: opts?.multiple ?? false,
        title: opts?.title ?? t("desktop.dialog.chooseFile"),
        defaultPath: opts?.defaultPath,
        extensions: opts?.extensions ?? ACCEPTED_FILE_EXTENSIONS,
      })
      if (!result) return
      try {
        for (const file of result.files) {
          const selected = new File([await window.api.readPickedFile(result.token, file.path)], file.name)
          attachmentPaths.set(selected, file.path)
          await onFile(selected)
        }
      } finally {
        await window.api.releasePickedFiles(result.token)
      }
    },

    getPathForFile(file) {
      return attachmentPaths.get(file) ?? window.api.getPathForFile(file)
    },

    openLink(url: string) {
      window.api.openLink(url)
    },
    openRecipeBrowser: (url: string, title: string) => window.api.openRecipeBrowser(url, title),
    async openPath(path: string, app?: string) {
      if (os === "windows") {
        const resolvedApp = app ? await window.api.resolveAppPath(app).catch(() => null) : null
        return window.api.openPath(path, resolvedApp ?? undefined)
      }
      return window.api.openPath(path, app)
    },

    back() {
      window.history.back()
    },

    forward() {
      window.history.forward()
    },

    storage,

    exportDebugLogs: (serverDiagnostics) => window.api.exportDebugLogs(serverDiagnostics),

    recordFatalRendererError: (error) => window.api.recordFatalRendererError(error),

    restart: async () => {
      await window.api.killSidecar().catch(() => undefined)
      window.api.relaunch()
    },

    device: {
      identity: () => window.api.deviceIdentity(),
      execute: (call) => window.api.deviceExecute(call),
      cancel: (id) => window.api.deviceCancel(id),
    },

    supervisor: {
      getState: () => window.api.supervisor.getState(),
      subscribe: (cb) => window.api.supervisor.subscribe(cb),
    },

    notify: async (title, description, href) => {
      const focused = await window.api.getWindowFocused().catch(() => document.hasFocus())
      if (focused) return

      const notification = new Notification(title, {
        body: description ?? "",
        icon: "/favicon-96x96-v3.png",
      })
      notification.onclick = () => {
        void window.api.showWindow()
        void window.api.setWindowFocus()
        handleNotificationClick(href)
        notification.close()
      }
    },

    fetch: (input, init) => fetch(input, init),

    getDisplayBackend: async () => {
      return window.api.getDisplayBackend().catch(() => null)
    },

    setDisplayBackend: async (backend) => {
      await window.api.setDisplayBackend(backend)
    },

    webviewZoom,

    getPinchZoomEnabled: async () => (await storage(SETTINGS_SCOPE).getItem(PINCH_ZOOM_KEY)) === "true",

    setPinchZoomEnabled: async (enabled: boolean) => {
      await storage(SETTINGS_SCOPE).setItem(PINCH_ZOOM_KEY, String(enabled))
      await setPinchZoomEnabled(enabled)
    },

    checkAppExists: async (appName: string) => {
      return window.api.checkAppExists(appName)
    },

    async readClipboardImage() {
      const image = await window.api.readClipboardImage().catch(() => null)
      if (!image) return null
      const blob = new Blob([image.buffer], { type: "image/png" })
      return new File([blob], `pasted-image-${Date.now()}.png`, {
        type: "image/png",
      })
    },

    readClipboardText: () => window.api.readClipboardText(),

    writeClipboardText: (text: string) => window.api.writeClipboardText(text),
  }
}

setBootPhaseReporter((phase) => window.api.markBootPhase(phase))

let menuTrigger = null as null | ((id: string) => void)
window.api.onMenuCommand((id) => {
  menuTrigger?.(id)
})
listenForDeepLinks()
listenForRecipePackages()

render(() => {
  let home: ServerConnection.HttpBase | undefined
  const initialized = window.api.awaitInitialization().then((data) => {
    home = { url: data.url, username: data.username ?? undefined, password: data.password ?? undefined }
    return data
  })
  const storage = createServerStorage({ home: () => home, ready: initialized.catch(() => undefined) })
  addEventListener("pagehide", () => void storage.flush())
  const platform = createPlatform(storage)
  const [sidecar] = createResource(() => initialized)
  const loadLocale = async () => {
    if ((await initialized.then(() => true).catch(() => false)) === false) return
    void initI18n(() => storage("novaclaw.global.dat").getItem("language"))
    if ((await storage(SETTINGS_SCOPE).getItem(PINCH_ZOOM_KEY).catch(() => null)) === "true")
      void setPinchZoomEnabled(true)
    const raw = await storage("novaclaw.global.dat").getItem("language").catch(() => null)
    if (!raw) return
    const locale = raw.match(/"locale"\s*:\s*"([^"]+)"/)?.[1]
    if (!locale) return
    const next = normalizeLocale(locale)
    if (next !== "en") await loadLocaleDict(next)
    return next satisfies Locale
  }

  const [windowCount] = createResource(() => window.api.getWindowCount())

  const [locale] = createResource(loadLocale)

  function handleClick(e: MouseEvent) {
    const link = (e.target as HTMLElement).closest("a.external-link") as HTMLAnchorElement | null
    if (link?.href) {
      e.preventDefault()
      platform.openLink(link.href)
    }
  }

  function Inner() {
    const cmd = useCommand()
    menuTrigger = (id) => cmd.trigger(id)

    const theme = useTheme()

    createEffect(() => {
      theme.themeId()
      theme.mode()
      const bg = getComputedStyle(document.documentElement).getPropertyValue("--background-base").trim()
      if (bg) {
        void window.api.setBackgroundColor(bg)
      }
    })

    return null
  }

  function App() {
    const startup = useStartupScreen()
    const ready = createMemo(
      () => !sidecar.loading && !windowCount.loading && !locale.loading,
    )
    createEffect(() => {
      if (ready()) return
      startup.report(locale.loading ? "preferences" : sidecar.loading ? "server" : "desktop")
    })
    const servers = createMemo(() => {
      const data = initializationData(sidecar)
      const list: ServerConnection.Any[] = []
      if (data) {
        list.push({
          displayName: "Local Server",
          type: "sidecar",
          variant: "base",
          http: {
            url: data.url,
            username: data.username ?? undefined,
            password: data.password ?? undefined,
          },
        })
      }
      return list
    })
    const effectiveDefaultServer = createMemo(() => ServerConnection.Key.make(startupServerKey(null)))

    return (
      <Show when={ready()}>
        <Show when={effectiveDefaultServer()} keyed>
          {(key) => (
            <AppInterface defaultServer={key} servers={servers()} router={MemoryRouter}>
              <Inner />
            </AppInterface>
          )}
        </Show>
      </Show>
    )
  }

  onMount(() => {
    document.addEventListener("click", handleClick)
    onCleanup(() => {
      document.removeEventListener("click", handleClick)
    })
    requestAnimationFrame(() => reportBootPhase("renderer-interactive"))
  })

  return (
    <PlatformProvider value={platform}>
      <AppBaseProviders locale={locale.latest}>
        <StartupScreen initialStage="desktop">
          <Show when={true}>{(_) => <App />}</Show>
        </StartupScreen>
      </AppBaseProviders>
    </PlatformProvider>
  )
}, root!)
