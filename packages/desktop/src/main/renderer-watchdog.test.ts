import { describe, expect, test } from "bun:test"
import {
  MAX_RENDERER_RELOADS,
  RENDERER_GRACE_MS,
  rendererRecovery,
} from "./renderer-watchdog-policy"
import { createRendererWatchdog, type RendererWindow } from "./renderer-watchdog"


const at = (unresponsiveForMs: number, reloadsSoFar: number) =>
  rendererRecovery({ unresponsiveForMs, reloadsSoFar, graceMs: 10, maxReloads: 2 })

describe("rendererRecovery", () => {
  test("a slow frame is left alone — Electron raises this for work that still finishes", () => {
    expect(at(0, 0).kind).toBe("wait")
    expect(at(9, 0).kind).toBe("wait")
    expect(rendererRecovery({ unresponsiveForMs: RENDERER_GRACE_MS - 1, reloadsSoFar: 0 }).kind).toBe("wait")
  })

  test("a window still dead after the grace period is rebuilt", () => {
    expect(at(10, 0)).toEqual({ kind: "reload", attempt: 1 })
    expect(at(60_000, 0)).toEqual({ kind: "reload", attempt: 1 })
    expect(rendererRecovery({ unresponsiveForMs: RENDERER_GRACE_MS, reloadsSoFar: 0 })).toEqual({
      kind: "reload",
      attempt: 1,
    })
  })

  test("a second wedge is recovered too", () => {
    expect(at(60_000, 1)).toEqual({ kind: "reload", attempt: 2 })
  })

  test("🔴 a window that keeps wedging is REPORTED, not reloaded forever", () => {
    expect(at(60_000, 2)).toEqual({ kind: "give-up", attempt: 3 })
    expect(at(60_000, 9)).toEqual({ kind: "give-up", attempt: 10 })
  })

  test("the grace period and the ceiling are the documented numbers", () => {
    expect(RENDERER_GRACE_MS).toBe(10_000)
    expect(MAX_RENDERER_RELOADS).toBe(2)
    expect(RENDERER_GRACE_MS).toBeGreaterThan(1_000)
    expect(RENDERER_GRACE_MS).toBeLessThan(30_000)
  })
})

function fakeWindow(over: Partial<RendererWindow> = {}) {
  const reloads: number[] = []
  const win: RendererWindow = {
    isDestroyed: () => false,
    reload: () => reloads.push(Date.now()),
    webContents: { isDestroyed: () => false, isDevToolsOpened: () => false },
    ...over,
  }
  return { win, reloads }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 40))

describe("createRendererWatchdog", () => {
  test("reloads a window that is still dead when the grace expires", async () => {
    const { win, reloads } = fakeWindow()
    const recovered: number[] = []
    const watchdog = createRendererWatchdog(win, {
      onRecovered: (attempt) => recovered.push(attempt),
      onGivenUp: () => {},
      graceMs: 10,
    })
    watchdog.arm()
    await settle()
    expect(reloads).toHaveLength(1)
    expect(recovered).toEqual([1])
    expect(watchdog.reloadsSoFar()).toBe(1)
  })

  test("🔴 a window that RECOVERS is never reloaded", async () => {
    const { win, reloads } = fakeWindow()
    const watchdog = createRendererWatchdog(win, { onRecovered: () => {}, onGivenUp: () => {}, graceMs: 20 })
    watchdog.arm()
    watchdog.disarm()
    await settle()
    expect(reloads).toHaveLength(0)
    expect(watchdog.reloadsSoFar()).toBe(0)
  })

  test("arming twice does not stack timers into a double reload", async () => {
    const { win, reloads } = fakeWindow()
    const watchdog = createRendererWatchdog(win, { onRecovered: () => {}, onGivenUp: () => {}, graceMs: 10 })
    watchdog.arm()
    watchdog.arm()
    watchdog.arm()
    await settle()
    expect(reloads).toHaveLength(1)
  })

  test("a window that keeps wedging is given up on, and stops being reloaded", async () => {
    const { win, reloads } = fakeWindow()
    const givenUp: number[] = []
    const watchdog = createRendererWatchdog(win, {
      onRecovered: () => {},
      onGivenUp: (attempt) => givenUp.push(attempt),
      graceMs: 10,
      maxReloads: 2,
    })
    for (let episode = 0; episode < 5; episode++) {
      watchdog.arm()
      await settle()
    }
    expect(reloads).toHaveLength(2)
    expect(givenUp.length).toBeGreaterThan(0)
    expect(new Set(givenUp)).toEqual(new Set([3]))
  })

  test("a destroyed window is never reloaded", async () => {
    const { win, reloads } = fakeWindow({ isDestroyed: () => true })
    const watchdog = createRendererWatchdog(win, { onRecovered: () => {}, onGivenUp: () => {}, graceMs: 10 })
    watchdog.arm()
    await settle()
    expect(reloads).toHaveLength(0)
  })

  test("a window being debugged is left for the person looking at it", async () => {
    const { win, reloads } = fakeWindow({ webContents: { isDestroyed: () => false, isDevToolsOpened: () => true } })
    const watchdog = createRendererWatchdog(win, { onRecovered: () => {}, onGivenUp: () => {}, graceMs: 10 })
    watchdog.arm()
    await settle()
    expect(reloads).toHaveLength(0)
  })
})
