import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import type { AsyncStorage } from "@solid-primitives/storage"
import { memoryStorage } from "@/utils/server-storage"
import { createMemo, createResource, createRoot } from "solid-js"
import { createStore } from "solid-js/store"


type PersistedFn = typeof import("@/utils/persist").persisted
let persisted: PersistedFn
const platform = { ...(await import("@/context/platform")) }
let active = false
afterEach(() => {
  active = false
})

let mode: { platform: string; storage?: (name?: string) => AsyncStorage } = { platform: "web", storage: memoryStorage() }

beforeAll(async () => {
  mock.module("@/context/platform", () => ({
    ...platform,
    usePlatform: () => (active ? mode : platform.usePlatform()),
  }))
  persisted = (await import("@/utils/persist")).persisted
})

beforeEach(() => {
  active = true
  localStorage.clear()
  mode = { platform: "web", storage: memoryStorage() }
})

describe("persisted readiness contract (P1)", () => {
  test("an empty server-kept store: ready.promise is ALWAYS a resolving Promise, and ready() is true once it has", async () => {
    const [state, , , ready] = createRoot(() => persisted("p1-empty", createStore({ v: 1 })))
    expect(ready.promise).toBeInstanceOf(Promise)
    await ready.promise
    expect(ready()).toBe(true)
    expect(state.v).toBe(1)
  })

  test("a resource over ready.promise resolves on a WARM store (the autofocus failure mode)", async () => {
    const { res, dispose } = createRoot((dispose) => {
      const [, , , ready] = persisted("p1-warm", createStore({ v: 1 }))
      const [res] = createResource(
        () => ready.promise,
        (promise) => promise.then(() => true),
      )
      return { res, dispose }
    })
    for (let i = 0; i < 50 && res.state !== "ready"; i++) await new Promise((r) => setTimeout(r, 10))
    expect(res.state).toBe("ready")
    expect(res.latest).toBe(true)
    dispose()
  })

  test("async (desktop) store: ready.promise gates the load; the loaded value lands", async () => {
    const backing = new Map<string, string>([["p1-async", JSON.stringify({ v: 42 })]])
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    mode = {
      platform: "desktop",
      storage: () => ({
        getItem: async (key) => {
          await gate
          return backing.get(key) ?? null
        },
        setItem: async (key, value) => {
          backing.set(key, value)
        },
        removeItem: async (key) => {
          backing.delete(key)
        },
        clear: async () => undefined,
        key: async () => null,
        getLength: async () => 0,
        length: Promise.resolve(0),
      }),
    }
    const { state, ready, dispose } = createRoot((dispose) => {
      const [state, , , ready] = persisted<{ v: number }>("p1-async", createStore({ v: 0 }))
      return { state, ready, dispose }
    })
    expect(ready()).toBe(false)
    expect(ready.promise).toBeInstanceOf(Promise)
    release()
    await ready.promise
    for (let i = 0; i < 50 && !ready(); i++) await new Promise((r) => setTimeout(r, 10))
    expect(ready()).toBe(true)
    expect(state.v).toBe(42)
    dispose()
  })

  test("writes after ready survive into storage and a second mount reads them (round-trip)", async () => {
    const first = createRoot((dispose) => {
      const [, setState, , ready] = persisted<{ v: number }>("p1-write", createStore({ v: 1 }))
      return { setState, ready, dispose }
    })
    await first.ready.promise
    first.setState("v", 7)
    first.dispose()
    const second = createRoot((dispose) => {
      const [state, , , ready] = persisted<{ v: number }>("p1-write", createStore({ v: 1 }))
      return { state, ready, dispose }
    })
    await second.ready.promise
    expect(second.state.v).toBe(7)
    second.dispose()
  })
})

describe("a persisted read that REJECTS settles instead of throwing", () => {
  const rejecting = (): AsyncStorage => ({
    getItem: async () => {
      throw new Error("electron-store: EACCES, config is locked")
    },
    setItem: async () => undefined,
    removeItem: async () => undefined,
    clear: async () => undefined,
    key: async () => null,
    getLength: async () => 0,
    length: Promise.resolve(0),
  })

  const healthy = (value: unknown): AsyncStorage => {
    const backing = new Map<string, string>([["p1-outcome", JSON.stringify(value)]])
    return {
      getItem: async (key) => backing.get(key) ?? null,
      setItem: async (key, next) => {
        backing.set(key, next)
      },
      removeItem: async (key) => {
        backing.delete(key)
      },
      clear: async () => undefined,
      key: async () => null,
      getLength: async () => 0,
      length: Promise.resolve(0),
    }
  }

  const settle = async (ready: () => boolean) => {
    for (let i = 0; i < 50 && !ready(); i++) await new Promise((r) => setTimeout(r, 10))
  }

  test("the rejection is carried by ready.promise and never thrown", async () => {
    mode = { platform: "desktop", storage: rejecting }
    const { state, ready, dispose } = createRoot((dispose) => {
      const [state, , , ready] = persisted<{ v: number }>("p1-outcome", createStore({ v: 0 }))
      return { state, ready, dispose }
    })

    await expect(ready.promise).resolves.toBe(false)
    await settle(ready)
    expect(ready()).toBe(true)
    expect(state.v).toBe(0)
    dispose()
  })

  test("CONTROL — the same three readings on a store that loads", async () => {
    mode = { platform: "desktop", storage: () => healthy({ v: 42 }) }
    const { state, ready, dispose } = createRoot((dispose) => {
      const [state, , , ready] = persisted<{ v: number }>("p1-outcome", createStore({ v: 0 }))
      return { state, ready, dispose }
    })

    await expect(ready.promise).resolves.toBe(true)
    await settle(ready)
    expect(ready()).toBe(true)
    expect(state.v).toBe(42)
    dispose()
  })

  test("a resource over ready.promise — the composer's own expression — does not error", async () => {
    mode = { platform: "desktop", storage: rejecting }
    const { res, ready, dispose } = createRoot((dispose) => {
      const [, , , ready] = persisted<{ v: number }>("p1-outcome", createStore({ v: 0 }))
      const [res] = createResource(
        () => ready.promise,
        async (promise) => (await promise) === true,
      )
      return { res, ready, dispose }
    })

    for (let i = 0; i < 50 && res.state === "pending"; i++) await new Promise((r) => setTimeout(r, 10))
    expect(res.state).toBe("ready")
    expect(res.error).toBeUndefined()
    expect(res()).toBe(false)
    expect(createRoot((d) => (createMemo(() => ready())(), d(), true))).toBe(true)
    dispose()
  })
})
