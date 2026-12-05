import { ipcMain } from "electron"
import type { DeviceCall } from "../preload/types"
import { accountName } from "./account-name"
import { execute, identity } from "./device-executor"

export function registerDeviceIpc(options: { readonly enabled: boolean; readonly localServer: boolean }) {
  const running = new Map<string, AbortController>()
  ipcMain.handle("device-identity", () => identity(options.enabled, options.localServer))
  ipcMain.handle("account-name", () => accountName())
  ipcMain.handle("device-execute", async (_event, call: DeviceCall) => {
    const controller = new AbortController()
    running.set(call.id, controller)
    try {
      return await execute(call, controller.signal, options.enabled)
    } finally {
      running.delete(call.id)
    }
  })
  ipcMain.handle("device-cancel", (_event, id: string) => {
    running.get(id)?.abort()
    running.delete(id)
  })
}
