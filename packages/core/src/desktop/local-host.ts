export * as DesktopLocalHost from "./local-host"

import helperSource from "./windows-helper.ps1" with { type: "text" }
import type { DesktopProtocol } from "./protocol"
import { WindowsHost } from "./windows-host"
import { X11Host } from "./x11-host"

let windowsHost: ReturnType<typeof WindowsHost.make> | undefined
const x11Hosts = new Map<string, DesktopProtocol.Host>()

export const get = (display: string | undefined): DesktopProtocol.Host | undefined => {
  if (process.platform === "win32") return (windowsHost ??= WindowsHost.make(helperSource))
  if (display === undefined || display === "") return undefined
  const existing = x11Hosts.get(display)
  if (existing) return existing
  const created = X11Host.make(display)
  x11Hosts.set(display, created)
  return created
}

export const stop = async (): Promise<void> => {
  const host = windowsHost
  windowsHost = undefined
  await host?.stop()
}
