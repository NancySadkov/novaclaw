import { rendererRecovery, RENDERER_GRACE_MS, MAX_RENDERER_RELOADS } from "./renderer-watchdog-policy"

export type { RendererRecovery } from "./renderer-watchdog-policy"

export interface RendererWindow {
  isDestroyed(): boolean
  reload(): void
  webContents: { isDestroyed(): boolean; isDevToolsOpened(): boolean }
}

export function createRendererWatchdog(
  win: RendererWindow,
  input: {
    readonly onRecovered: (attempt: number) => void
    readonly onGivenUp: (attempt: number) => void
    readonly graceMs?: number
    readonly maxReloads?: number
  },
) {
  let reloads = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let downSince: number | undefined

  const clearTimer = () => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
  }

  const act = () => {
    timer = undefined
    if (win.isDestroyed() || win.webContents.isDestroyed()) return
    if (win.webContents.isDevToolsOpened()) return
    const decision = rendererRecovery({
      unresponsiveForMs: Date.now() - (downSince ?? Date.now()),
      reloadsSoFar: reloads,
      ...(input.graceMs === undefined ? {} : { graceMs: input.graceMs }),
      ...(input.maxReloads === undefined ? {} : { maxReloads: input.maxReloads }),
    })
    if (decision.kind === "wait") return
    if (decision.kind === "reload") {
      reloads = decision.attempt
      downSince = undefined
      clearTimer()
      input.onRecovered(decision.attempt)
      win.reload()
      return
    }
    downSince = undefined
    clearTimer()
    input.onGivenUp(decision.attempt)
  }

  const arm = () => {
    if (downSince !== undefined || win.isDestroyed()) return
    downSince = Date.now()
    clearTimer()
    timer = setTimeout(act, input.graceMs ?? RENDERER_GRACE_MS)
  }

  const disarm = () => {
    downSince = undefined
    clearTimer()
  }

  return { arm, disarm, reloadsSoFar: () => reloads }
}
