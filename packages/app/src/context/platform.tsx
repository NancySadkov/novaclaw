import { createSimpleContext } from "@novaclaw/ui/context"
import type { DeviceLink } from "@novaclaw/core/device-link/device-link"
import type { ServerStorage } from "@/utils/server-storage"
import type { Accessor } from "solid-js"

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

  storage?: ServerStorage

  fetch?: typeof fetch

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

  device?: DevicePlatform

  accountName?(): Promise<string | undefined>
}

export type DevicePlatform = {
  identity(): Promise<{
    key: string
    label: string
    platform: "desktop"
    capabilities: DeviceLink.Capability[]
    enabled: boolean
    localServer: boolean
  }>
  execute(call: import("@/device-link/link").Call): Promise<import("@/device-link/link").Answer>
  cancel(id: string): Promise<void>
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
      }
  )

export type DisplayBackend = "auto" | "wayland"

export const { use: usePlatform, provider: PlatformProvider } = createSimpleContext({
  name: "Platform",
  init: (props: { value: Platform }) => {
    return props.value
  },
})
