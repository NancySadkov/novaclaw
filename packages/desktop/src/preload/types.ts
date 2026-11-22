import type { SuperviseStatus } from "@novaclaw/script/supervise"
export type { SuperviseStatus }
export type ServerReadyData = {
  url: string
  username: string | null
  password: string | null
}

export type SupervisorAPI = {
  getState: () => Promise<SuperviseStatus>
  subscribe: (cb: (state: SuperviseStatus) => void) => () => void
}

export type LinuxDisplayBackend = "wayland" | "auto"
export type TitlebarTheme = {
  mode: "light" | "dark"
}
export type FatalRendererError = {
  error: string
  url: string
  version?: string
  platform: string
  os?: string
}

export type DeviceCapability = "shell" | "files" | "upload" | "download"

export type DeviceIdentity = {
  key: string
  label: string
  platform: "desktop"
  capabilities: DeviceCapability[]
  enabled: boolean
  localServer: boolean
}

export type DeviceCall = {
  type: "call"
  id: string
  capability: DeviceCapability
  action: string
  args: Record<string, unknown>
  timeoutMs: number
  agent: string
}

export type DeviceAnswer = {
  ok: boolean
  output?: string
  error?: string
  name?: string
  data?: string
  exitCode?: number
}

export type ElectronAPI = {
  deviceIdentity: () => Promise<DeviceIdentity>
  deviceExecute: (call: DeviceCall) => Promise<DeviceAnswer>
  deviceCancel: (id: string) => Promise<void>
  killSidecar: () => Promise<void>
  supervisor: SupervisorAPI
  awaitInitialization: () => Promise<ServerReadyData>
  consumeInitialDeepLinks: () => Promise<string[]>
  consumeInitialRecipePackages: () => Promise<{ name: string; bytes: Uint8Array }[]>
  getDisplayBackend: () => Promise<LinuxDisplayBackend | null>
  setDisplayBackend: (backend: LinuxDisplayBackend | null) => Promise<void>
  checkAppExists: (appName: string) => Promise<boolean>
  resolveAppPath: (appName: string) => Promise<string | null>

  getWindowCount: () => Promise<number>
  onMenuCommand: (cb: (id: string) => void) => () => void
  onDeepLink: (cb: (urls: string[]) => void) => () => void
  onRecipePackage: (cb: (packages: { name: string; bytes: Uint8Array }[]) => void) => () => void

  openDirectoryPicker: (opts?: {
    multiple?: boolean
    title?: string
    defaultPath?: string
  }) => Promise<string | string[] | null>
  openFilePicker: (opts?: {
    multiple?: boolean
    title?: string
    defaultPath?: string
    extensions?: string[]
  }) => Promise<{ token: string; files: { path: string; name: string; size: number }[] } | null>
  readPickedFile: (token: string, path: string) => Promise<ArrayBuffer>
  releasePickedFiles: (token: string) => Promise<void>
  getPathForFile: (file: File) => string
  saveFilePicker: (opts?: { title?: string; defaultPath?: string }) => Promise<{ token: string; path: string } | null>
  writePickedFile: (token: string, content: string) => Promise<void>
  openLink: (url: string) => void
  openRecipeBrowser: (url: string, title: string) => Promise<void>
  openPath: (path: string, app?: string) => Promise<void>
  readClipboardImage: () => Promise<{ buffer: ArrayBuffer; width: number; height: number } | null>
  readClipboardText: () => Promise<string>
  writeClipboardText: (text: string) => Promise<void>
  showNotification: (title: string, body?: string) => void
  getWindowFocused: () => Promise<boolean>
  setWindowFocus: () => Promise<void>
  showWindow: () => Promise<void>
  relaunch: () => void
  getZoomFactor: () => Promise<number>
  setZoomFactor: (factor: number) => Promise<void>
  setPinchZoomEnabled: (enabled: boolean) => Promise<void>
  onPinchZoomEnabledChanged: (cb: (enabled: boolean) => void) => () => void
  onZoomFactorChanged: (cb: (factor: number) => void) => () => void
  setTitlebar: (theme: TitlebarTheme) => Promise<void>
  beginWindowDrag: (clientX: number, clientY: number) => void
  moveWindowDrag: () => void
  endWindowDrag: () => void
  setBackgroundColor: (color: string) => Promise<void>
  exportDebugLogs: (serverDiagnostics?: string) => Promise<string>
  recordFatalRendererError: (error: FatalRendererError) => Promise<void>
  markBootPhase: (phase: "renderer-interactive" | "shell-ready" | "client-connected" | "first-chat-token") => void
}
