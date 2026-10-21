import { createSimpleContext } from "@novaclaw/ui/context"
import type { AsyncStorage, SyncStorage } from "@solid-primitives/storage"
import type { Accessor } from "solid-js"
import { ServerConnection } from "./server"

type PickerPaths = string | string[] | null
type OpenDirectoryPickerOptions = { title?: string; multiple?: boolean }
type OpenAttachmentPickerOptions = {
  title?: string
  multiple?: boolean
  accept?: string[]
  extensions?: string[]
  defaultPath?: string
}
type PlatformName = "web" | "desktop"
type DesktopOS = "macos" | "windows" | "linux"

export type FatalRendererErrorLog = {
  error: string
  url: string
  version?: string
  platform: PlatformName
  os?: DesktopOS
}

type PlatformBase = {
  version?: string

  openLink(url: string): void

  openPath?(path: string, app?: string): Promise<void>
  openRecipeBrowser?(url: string, title: string): Promise<void>

  restart(): Promise<void>

  back(): void

  forward(): void

  notify(title: string, description?: string, href?: string): Promise<void>

  openAttachmentPickerDialog?(
    opts: OpenAttachmentPickerOptions,
    onFile: (file: File) => Promise<unknown>,
  ): Promise<void>

  getPathForFile?(file: File): string

  storage?: (name?: string) => SyncStorage | AsyncStorage

  fetch?: typeof fetch

  getDefaultServer?(): Promise<ServerConnection.Key | null>

  setDefaultServer?(url: ServerConnection.Key | null): Promise<void> | void

  getDisplayBackend?(): Promise<DisplayBackend | null> | DisplayBackend | null

  setDisplayBackend?(backend: DisplayBackend): Promise<void>

  webviewZoom?: Accessor<number>

  getPinchZoomEnabled?(): Promise<boolean> | boolean

  setPinchZoomEnabled?(enabled: boolean): Promise<void> | void

  checkAppExists?(appName: string): Promise<boolean>

  readClipboardImage?(): Promise<File | null>

  readClipboardText?(): Promise<string>
  writeClipboardText?(text: string): Promise<void>

  exportDebugLogs?(serverDiagnostics?: string): Promise<string>

  recordFatalRendererError?(error: FatalRendererErrorLog): Promise<void>

  supervisor?: SupervisorPlatform
}

export type SupervisorPhase =
  | { phase: "starting" }
  | { phase: "running" }
  | { phase: "stopped" }
  | { phase: "restarting"; reason: string; attempt: number; nextAttemptInMs: number }
  | { phase: "gave-up"; reason: string; attempts: number }

export type SupervisorPlatform = {
  getState(): Promise<SupervisorPhase>
  subscribe(cb: (state: SupervisorPhase) => void): () => void
}

export type Platform = PlatformBase &
  (
    | { platform: "web"; os?: never }
    | {
        platform: "desktop"
        os?: DesktopOS
        openDirectoryPickerDialog(opts?: OpenDirectoryPickerOptions): Promise<PickerPaths>
      }
  )

export type DisplayBackend = "auto" | "wayland"

export const { use: usePlatform, provider: PlatformProvider } = createSimpleContext({
  name: "Platform",
  init: (props: { value: Platform }) => {
    return props.value
  },
})
