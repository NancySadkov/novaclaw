import type { AsyncStorage } from "@solid-primitives/storage"
import type { ServerConnection } from "@/context/server"
import { InstanceFetchError, instanceFetch } from "./instance-fetch"

export const DEFAULT_SCOPE = "default.dat"

const FLUSH_DELAY_MS = 150

const RETRY_MS = 2_000

type Fetcher = typeof instanceFetch

export interface ServerStorageOptions {
  readonly home: () => ServerConnection.HttpBase | undefined
  readonly ready?: Promise<unknown>
  readonly fetcher?: Fetcher
  readonly schedule?: (run: () => void, ms: number) => void
}

export interface ServerStorage {
  (name?: string): AsyncStorage
  readonly flush: () => Promise<void>
}

export const encodeKey = (key: string) => key.replace(/%/g, "%25").replace(/\u0000/g, "%00")

export const decodeKey = (key: string) => key.replace(/%00/g, "\u0000").replace(/%25/g, "%")

const refusedForGood = (error: unknown) =>
  error instanceof InstanceFetchError && error.status >= 400 && error.status < 500

const route = (scope: string, key?: string) =>
  key === undefined
    ? `api/client-state/${encodeURIComponent(scope)}`
    : `api/client-state/${encodeURIComponent(scope)}/${encodeURIComponent(encodeKey(key))}`

export function memoryStorage(): ServerStorage {
  const scopes = new Map<string, Map<string, string>>()
  const named = ((name = DEFAULT_SCOPE) => {
    const values = scopes.get(name) ?? new Map<string, string>()
    scopes.set(name, values)
    const storage: AsyncStorage = {
      getItem: async (key) => values.get(key) ?? null,
      setItem: async (key, value) => void values.set(key, value),
      removeItem: async (key) => void values.delete(key),
      clear: async () => values.clear(),
      key: async (index: number) => [...values.keys()][index] ?? null,
      getLength: async () => values.size,
      get length() {
        return storage.getLength()
      },
    }
    return storage
  }) as ServerStorage
  Object.defineProperty(named, "flush", { value: async () => undefined })
  return named
}

export function createServerStorage(options: ServerStorageOptions): ServerStorage {
  const fetcher = options.fetcher ?? instanceFetch
  const schedule = options.schedule ?? ((run, ms) => void setTimeout(run, ms))
  const scopes = new Map<string, { storage: AsyncStorage; flush: () => Promise<void> }>()

  const home = () => {
    const server = options.home()
    if (server === undefined) throw new Error("The home server is not known yet, so the client has no state to read.")
    return server
  }

  const createScope = (scope: string) => {
    let loaded: Promise<Map<string, string>> | undefined
    const pending = new Map<string, string | null>()
    let flushing: Promise<void> | undefined
    let queued = false

    const load = () =>
      (loaded ??= Promise.resolve(options.ready)
        .then(() => fetcher<Record<string, string>>(home(), { route: route(scope) }))
        .then((data) => new Map(Object.entries(data ?? {}).map(([key, value]) => [decodeKey(key), value])))
        .catch((error) => {
          loaded = undefined
          throw error
        }))

    const flush = async (): Promise<void> => {
      if (flushing) return flushing
      flushing = (async () => {
        const batch = [...pending.entries()]
        pending.clear()
        const failed: [string, string | null][] = []
        for (const [key, value] of batch) {
          try {
            if (value === null) await fetcher(home(), { route: route(scope, key), method: "DELETE" })
            else await fetcher(home(), { route: route(scope, key), method: "PUT", body: { value } })
          } catch (error) {
            if (refusedForGood(error)) console.error(`home server refused client state ${scope}/${key}`, error)
            else failed.push([key, value])
          }
        }
        for (const [key, value] of failed) if (!pending.has(key)) pending.set(key, value)
        if (failed.length > 0) later(RETRY_MS)
      })().finally(() => {
        flushing = undefined
      })
      return flushing
    }

    const later = (ms: number) => {
      if (queued) return
      queued = true
      schedule(() => {
        queued = false
        void flush()
      }, ms)
    }

    const put = async (key: string, value: string | null) => {
      const values = await load()
      if (value === null) values.delete(key)
      else values.set(key, value)
      pending.set(key, value)
      later(FLUSH_DELAY_MS)
    }

    const storage: AsyncStorage = {
      getItem: async (key) => (await load()).get(key) ?? null,
      setItem: (key, value) => put(key, value),
      removeItem: (key) => put(key, null),
      clear: async () => {
        for (const key of [...(await load()).keys()]) await put(key, null)
      },
      key: async (index: number) => [...(await load()).keys()][index] ?? null,
      getLength: async () => (await load()).size,
      get length() {
        return storage.getLength()
      },
    }
    return { storage, flush }
  }

  const named = ((name = DEFAULT_SCOPE) => {
    const existing = scopes.get(name)
    if (existing) return existing.storage
    const created = createScope(name)
    scopes.set(name, created)
    return created.storage
  }) as ServerStorage
  Object.defineProperty(named, "flush", {
    value: async () => {
      await Promise.all([...scopes.values()].map((entry) => entry.flush()))
    },
  })
  return named
}
