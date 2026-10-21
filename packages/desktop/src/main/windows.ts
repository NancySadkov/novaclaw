import windowState from "electron-window-state"
import { resolveThemeVariant } from "@novaclaw/ui/theme/resolve"
import type { DesktopTheme } from "@novaclaw/ui/theme/types"
import novaThemeJson from "../../../ui/src/theme/themes/nova.json"
import { app, BrowserWindow, dialog, net, nativeImage, nativeTheme, protocol, shell } from "electron"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { Readable } from "node:stream"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { TitlebarTheme } from "../preload/types"
import { CSP_HEADER, rendererCsp } from "./csp"
import { THEME_PRELOAD_SHA256 } from "./constants"
import { HTML_EMBED_CSP, isHtmlEmbedDocument } from "@novaclaw/schema/html-embed"
import { exportDebugLogs, write as writeLog } from "./logging"
import {
  createNavigationGuard,
  isRendererUrl as isRendererUrlFor,
  RENDERER_HOST,
  RENDERER_PROTOCOL,
} from "./navigation"
import { resolveRendererDevUrl } from "./renderer-url"
import { getStore } from "./store"
import { PINCH_ZOOM_ENABLED_KEY } from "./store-keys"
import { createUnresponsiveSampler } from "./unresponsive"
import { createRendererWatchdog } from "./renderer-watchdog"
import { preloadFailureRecovery } from "./preload-recovery"
import { mainRuntimeDirectory } from "./runtime-path"
import { parseRendererByteRange } from "./renderer-byte-range"

const moduleDirectory = dirname(fileURLToPath(import.meta.url))
const root = mainRuntimeDirectory({
  packaged: app.isPackaged,
  appPath: app.isPackaged ? app.getAppPath() : "",
  moduleDirectory,
})
const rendererRoot = join(root, "../renderer")
const rendererProtocol = RENDERER_PROTOCOL
const rendererHost = RENDERER_HOST
const clipboardWritePermission = "clipboard-sanitized-write"
const notificationPermission = "notifications"
const rendererPermissions = new Set([clipboardWritePermission, notificationPermission])
const novaTheme = novaThemeJson as DesktopTheme
const novaBackground = {
  light: resolveThemeVariant(novaTheme.light, false)["background-base"],
  dark: resolveThemeVariant(novaTheme.dark, true)["background-base"],
}
let rendererCspCache: string | undefined
const RENDERER_CSP = () => (rendererCspCache ??= rendererCsp(THEME_PRELOAD_SHA256))

export const PRELOAD_READY_TIMEOUT_MS = 15_000

protocol.registerSchemesAsPrivileged([
  {
    scheme: rendererProtocol,
    privileges: {
      secure: true,
      standard: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
])

let backgroundColor: string | undefined
let relaunchHandler = () => {
  app.relaunch()
  app.exit(0)
}
const titlebarThemes = new WeakMap<BrowserWindow, Partial<TitlebarTheme>>()
const pinchZoomEnabled = new WeakMap<BrowserWindow, boolean>()
const titlebarHeight = 40
const maxZoomLevel = 10
const minZoomLevel = 0.2

export function setRelaunchHandler(handler: () => void) {
  relaunchHandler = handler
}

export function setBackgroundColor(color: string) {
  backgroundColor = color
  BrowserWindow.getAllWindows().forEach((win) => win.setBackgroundColor(color))
}

export function getBackgroundColor(): string | undefined {
  return backgroundColor
}

function iconsDir() {
  return app.isPackaged ? join(process.resourcesPath, "icons") : join(root, "../../resources/icons")
}

function iconPath() {
  const ext = process.platform === "win32" ? "ico" : "png"
  return join(iconsDir(), `icon.${ext}`)
}

function tone() {
  return nativeTheme.shouldUseDarkColors ? "dark" : "light"
}

function defaultBackgroundColor() {
  return novaBackground[tone()]
}

function overlay(theme: Partial<TitlebarTheme> = {}, zoom = 1) {
  const mode = theme.mode ?? tone()
  return {
    color: "#00000000",
    symbolColor: mode === "dark" ? "white" : "black",
    height: Math.max(titlebarHeight, Math.round(titlebarHeight * zoom)),
  }
}

export function setTitlebar(win: BrowserWindow, theme: Partial<TitlebarTheme> = {}) {
  titlebarThemes.set(win, theme)
  updateTitlebar(win)
}

export function updateTitlebar(win: BrowserWindow) {
  if (process.platform !== "win32") return
  win.setTitleBarOverlay(overlay(titlebarThemes.get(win), win.webContents.getZoomFactor()))
}

export function setPinchZoomEnabled(enabled: boolean) {
  getStore().set(PINCH_ZOOM_ENABLED_KEY, enabled)
  for (const win of BrowserWindow.getAllWindows()) {
    pinchZoomEnabled.set(win, enabled)
    win.webContents.send("pinch-zoom-enabled-changed", enabled)
    if (!enabled && win.webContents.getZoomFactor() !== 1) win.webContents.setZoomFactor(1)
    updateZoom(win)
  }
}

export function getPinchZoomEnabled() {
  return getStore().get(PINCH_ZOOM_ENABLED_KEY) === true
}

export function setDockIcon() {
  if (process.platform !== "darwin") return
  const icon = nativeImage.createFromPath(join(iconsDir(), "dock.png"))
  if (!icon.isEmpty()) app.dock?.setIcon(icon)
}

export function createMainWindow() {
  const state = windowState({
    defaultWidth: 1280,
    defaultHeight: 800,
  })

  const mode = tone()
  const win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    show: false,
    autoHideMenuBar: true,
    title: "NovaClaw",
    icon: iconPath(),
    backgroundColor: backgroundColor ?? defaultBackgroundColor(),
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hidden" as const,
          trafficLightPosition: { x: 12, y: 14 },
        }
      : {}),
    ...(process.platform === "win32"
      ? {
          frame: false,
          titleBarStyle: "hidden" as const,
          titleBarOverlay: overlay({ mode }),
        }
      : {}),
    webPreferences: {
      preload: join(root, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  allowRendererPermissions(win)
  wireWindowRecovery(win, "main")

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: "deny" }
  })

  wireNavigationGuard(win)


  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    const { responseHeaders = {} } = details
    addRendererHeaders(details.url, responseHeaders)
    callback({ responseHeaders })
  })

  state.manage(win)
  loadWindow(win, "index.html")
  wireZoom(win)

  win.once("ready-to-show", () => {
    win.show()
  })

  return win
}

export function registerRendererProtocol() {
  if (protocol.isProtocolHandled(rendererProtocol)) return

  protocol.handle(rendererProtocol, async (request) => {
    const url = new URL(request.url)
    if (url.host !== rendererHost) {
      writeLog("protocol", "rejected host", { url: request.url }, "warn")
      return new Response("Not found", { status: 404 })
    }

    const file = resolve(rendererRoot, `.${decodeURIComponent(url.pathname)}`)
    const rel = relative(rendererRoot, file)
    if (rel.startsWith("..") || isAbsolute(rel)) {
      writeLog("protocol", "rejected path", { url: request.url, file }, "warn")
      return new Response("Not found", { status: 404 })
    }

    try {
      const response = await net.fetch(pathToFileURL(file).toString())
      const requestedRange = request.headers.get("range")
      if (requestedRange && response.ok) {
        const size = (await stat(file)).size
        const range = parseRendererByteRange(requestedRange, size)
        if (!range) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } })
        await response.body?.cancel()
        const headers = new Headers(response.headers)
        headers.set("accept-ranges", "bytes")
        headers.set("content-range", `bytes ${range.start}-${range.end}/${size}`)
        headers.set("content-length", String(range.end - range.start + 1))
        return new Response(Readable.toWeb(createReadStream(file, range)) as unknown as BodyInit, {
          status: 206,
          headers,
        })
      }
      if (response.status >= 400) {
        writeLog(
          "protocol",
          "fetch failed",
          {
            url: request.url,
            file,
            status: response.status,
            statusText: response.statusText,
          },
          "error",
        )
      }
      return addHtmlDocumentHeaders(response, file)
    } catch (error) {
      writeLog("protocol", "fetch error", { url: request.url, file, error }, "error")
      return new Response("Not found", { status: 404 })
    }
  })
}

function loadWindow(win: BrowserWindow, html: string) {
  const devUrl = resolveRendererDevUrl(app.isPackaged, process.env.ELECTRON_RENDERER_URL)
  if (devUrl) {
    const url = new URL(html, devUrl)
    void win.loadURL(url.toString())
    return
  }

  void win.loadURL(`${rendererProtocol}://${rendererHost}/${html}`)
}

function wireWindowRecovery(win: BrowserWindow, name: string) {
  let showing = false
  let preloadSettled = false
  let preloadWatchdog: NodeJS.Timeout | undefined
  const sampler = createUnresponsiveSampler(win, name)

  const handle = async (button: string | undefined, wait: boolean) => {
    if (button === "Export Logs") {
      const sampling = sampler.stopAndFlush()
      await exportDebugLogs().catch((error) => writeLog("main", "failed to export debug logs", { error }, "error"))
      if (wait && sampling) sampler.start()
      return true
    }
    if (button === "Relaunch") {
      sampler.stopAndFlush()
      relaunchHandler()
      return false
    }
    if (button === "Quit") {
      sampler.stopAndFlush()
      app.quit()
    }
    return false
  }

  const show = async (message: string, detail: string, wait: boolean) => {
    if (showing || win.isDestroyed()) return
    showing = true
    try {
      while (!win.isDestroyed()) {
        const buttons = wait ? ["Relaunch", "Export Logs", "Keep Waiting"] : ["Relaunch", "Export Logs", "Quit"]
        const result = await dialog.showMessageBox(win, {
          type: "warning",
          buttons,
          defaultId: 0,
          cancelId: 2,
          message,
          detail,
        })
        if (await handle(buttons[result.response], wait)) continue
        return
      }
    } finally {
      showing = false
    }
  }

  const clearPreloadWatchdog = () => {
    if (preloadWatchdog === undefined) return
    clearTimeout(preloadWatchdog)
    preloadWatchdog = undefined
  }

  const markPreloadReady = () => {
    if (preloadSettled) return
    preloadSettled = true
    clearPreloadWatchdog()
  }

  const reportPreloadFailure = (recovery: { readonly message: string; readonly detail: string }) => {
    if (preloadSettled) return
    preloadSettled = true
    clearPreloadWatchdog()
    void show(recovery.message, recovery.detail, false)
  }

  const failed = (
    event: string,
    errorCode: number,
    errorDescription: string,
    validatedURL: string,
    isMainFrame: boolean,
  ) => {
    writeLog(
      "window",
      "renderer load failed",
      {
        window: name,
        event,
        errorCode,
        errorDescription,
        validatedURL,
        currentURL: win.webContents.getURL(),
        isMainFrame,
      },
      "error",
    )

    if (!isMainFrame || errorCode === -3) return
    void show(
      "NovaClaw failed to load",
      [`Window: ${name}`, `URL: ${validatedURL}`, `Error: ${errorCode} ${errorDescription}`].join("\n"),
      false,
    )
  }

  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    failed("did-fail-load", errorCode, errorDescription, validatedURL, isMainFrame)
  })
  win.webContents.on("did-fail-provisional-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    failed("did-fail-provisional-load", errorCode, errorDescription, validatedURL, isMainFrame)
  })
  win.webContents.on("render-process-gone", (_event, details) => {
    sampler.stopAndFlush()
    writeLog(
      "window",
      "renderer process gone",
      { window: name, currentURL: win.webContents.getURL(), details },
      "error",
    )
    void show(
      "NovaClaw window terminated unexpectedly",
      [`Window: ${name}`, `Reason: ${details.reason}`, `Code: ${details.exitCode ?? "<unknown>"}`].join("\n"),
      false,
    )
  })
  const watchdog = createRendererWatchdog(win, {
    onRecovered: (attempt) => {
      writeLog("window", "renderer recovered by reload", { window: name, attempt }, "warn")
    },
    onGivenUp: (attempt) => {
      writeLog("window", "renderer did not recover", { window: name, attempts: attempt }, "error")
      void show(
        "NovaClaw could not restart its window",
        "The interface stopped responding and did not come back. The details are in the logs.",
        true,
      )
    },
  })
  win.on("unresponsive", () => {
    writeLog("window", "renderer unresponsive", { window: name, currentURL: win.webContents.getURL() }, "error")
    sampler.start()
    watchdog.arm()
  })
  win.on("responsive", () => {
    writeLog("window", "renderer responsive", { window: name, currentURL: win.webContents.getURL() }, "error")
    watchdog.disarm()
    sampler.stopAndFlush()
  })
  win.on("closed", () => watchdog.disarm())
  win.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    if (message.toLowerCase().includes("terminal") || sourceId.toLowerCase().includes("terminal")) {
      writeLog("pty", "console", { window: name, level, message, line, sourceId })
    }
  })
  win.webContents.on("preload-error", (_event, preloadPath, error) => {
    writeLog("preload", "preload error", { window: name, preloadPath, error }, "error")
    const recovery = preloadFailureRecovery({ window: name, preloadPath, error })
    reportPreloadFailure(recovery)
  })

  win.webContents.on("ipc-message", (_event, channel) => {
    if (channel === "preload-ready") markPreloadReady()
  })
  preloadWatchdog = setTimeout(() => {
    reportPreloadFailure({
      message: "NovaClaw could not start",
      detail: [
        `Window: ${name}`,
        "The privileged preload bridge did not initialize within 15 seconds.",
        "Relaunch NovaClaw or export the logs for diagnosis.",
      ].join("\n"),
    })
  }, PRELOAD_READY_TIMEOUT_MS)
  win.once("closed", clearPreloadWatchdog)
}

const HASHED_ASSET = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/

function addHtmlDocumentHeaders(response: Response, file: string) {
  if (!file.toLowerCase().endsWith(".html")) {
    const headers = new Headers(response.headers)
    headers.set("accept-ranges", "bytes")
    headers.set(
      "cache-control",
      HASHED_ASSET.test(file) ? "public, max-age=31536000, immutable" : "public, max-age=3600",
    )
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }
  const headers = new Headers(response.headers)
  if (isHtmlEmbedDocument(file)) {
    headers.set(CSP_HEADER, HTML_EMBED_CSP)
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }
  headers.set(CSP_HEADER, RENDERER_CSP())
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

function wireNavigationGuard(win: BrowserWindow) {
  const guard = createNavigationGuard({
    origin: rendererOrigin,
    openExternal: (url) => void shell.openExternal(url),
    log: (message, url) => writeLog("navigation", message, { url }, "warn"),
  })

  win.webContents.on("will-navigate", (event, url) => guard(event, url))
  win.webContents.on("will-redirect", (event, url) => guard(event, url))
}

function allowRendererPermissions(win: BrowserWindow) {
  const webContentsId = win.webContents.id

  win.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(
      rendererPermissions.has(permission) &&
        isTrustedRendererUrl(details.requestingUrl) &&
        webContents.id === webContentsId,
    )
  })
  win.webContents.session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (!rendererPermissions.has(permission)) return false
    if (webContents && webContents.id !== webContentsId) return false
    return isTrustedRendererUrl(details.requestingUrl) || isTrustedRendererUrl(requestingOrigin)
  })
}

function isTrustedRendererUrl(value?: string) {
  return isRendererUrl(value)
}

function addRendererHeaders(value: string, headers: Record<string, any>) {
  if (!isRendererUrl(value, true)) return
  if (isHtmlEmbedDocument(new URL(value).pathname)) {
    upsertKeyValue(headers, CSP_HEADER, [HTML_EMBED_CSP])
    return
  }
  upsertKeyValue(headers, CSP_HEADER, [RENDERER_CSP()])
}

function rendererOrigin() {
  return { devUrl: resolveRendererDevUrl(app.isPackaged, process.env.ELECTRON_RENDERER_URL) }
}

function isRendererUrl(value?: string, html = false) {
  return isRendererUrlFor(value, rendererOrigin(), html)
}

function wireZoom(win: BrowserWindow) {
  pinchZoomEnabled.set(win, getPinchZoomEnabled())
  win.webContents.setZoomFactor(1)
  win.webContents.on("zoom-changed", (event, zoomDirection) => {
    event.preventDefault()
    if (pinchZoomEnabled.get(win)) {
      win.webContents.setZoomFactor(clampZoom(win.webContents.getZoomFactor() + (zoomDirection === "in" ? 0.2 : -0.2)))
      updateZoom(win)
      return
    }
    if (win.webContents.getZoomFactor() !== 1) win.webContents.setZoomFactor(1)
    updateZoom(win)
  })
}

function clampZoom(value: number) {
  return Math.min(Math.max(value, minZoomLevel), maxZoomLevel)
}

function updateZoom(win: BrowserWindow) {
  updateTitlebar(win)
  win.webContents.send("zoom-factor-changed", win.webContents.getZoomFactor())
}

function upsertKeyValue(obj: Record<string, any>, keyToChange: string, value: any) {
  const keyToChangeLower = keyToChange.toLowerCase()
  for (const key of Object.keys(obj)) {
    if (key.toLowerCase() === keyToChangeLower) {
      obj[key] = value
      return
    }
  }
  obj[keyToChange] = value
}
