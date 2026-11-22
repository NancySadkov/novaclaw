import { beforeAll, describe, expect, mock, test } from "bun:test"
import { ServerScope } from "./server-scope"
import { memoryStorage } from "./server-storage"

type PersistTestingType = typeof import("./persist").PersistTesting
type PersistType = typeof import("./persist").Persist
type RemovePersistedType = typeof import("./persist").removePersisted

const storage = memoryStorage()

let persistTesting: PersistTestingType
let Persist: PersistType
let removePersisted: RemovePersistedType

beforeAll(async () => {
  mock.module("@/context/platform", () => ({
    usePlatform: () => ({ platform: "web", storage }),
  }))
  const mod = await import("./persist")
  persistTesting = mod.PersistTesting
  Persist = mod.Persist
  removePersisted = mod.removePersisted
})

describe("persisted client state", () => {
  test("normalizer rejects malformed JSON payloads", () => {
    expect(persistTesting.normalize({ value: "ok" }, '{"value":"\\x"}')).toBeUndefined()
  })

  test("workspace storage sanitizes Windows filename characters", () => {
    const result = persistTesting.workspaceStorage("C:\\Users\\foo")
    expect(result).toStartWith("novaclaw.workspace.")
    expect(result.endsWith(".dat")).toBeTrue()
    expect(/[:\\/]/.test(result)).toBeFalse()
  })

  test("workspace target keeps raw path storage as legacy fallback", () => {
    const target = Persist.workspace("C:\\Users\\foo", "vcs")
    expect(target.storage).toBe(persistTesting.workspaceStorage("C:/Users/foo"))
    expect(target.legacyStorageNames).toEqual([persistTesting.workspaceStorage("C:\\Users\\foo")])
  })

  test("migrates legacy keys into the current scope", async () => {
    const target = Persist.workspace("C:/Users/foo", "demo", ["legacy.workspace"])
    const legacyStore = storage("default.dat")
    await legacyStore.setItem("legacy.workspace", '{"value":2}')
    const current = storage(target.storage)
    const result = await persistTesting.migrateLegacyAsync({
      current,
      legacyStore,
      stores: [],
      keys: target.legacy!,
      key: target.key,
      defaults: { value: 1 },
    })
    expect(result).toBe('{"value":2}')
    expect(await current.getItem(target.key)).toBe('{"value":2}')
    expect(await legacyStore.getItem("legacy.workspace")).toBeNull()
  })

  test("removing a persisted target clears it and its legacy scopes, through the platform's storage", async () => {
    const target = Persist.workspace("C:\\Users\\foo", "terminal")
    await storage(target.storage).setItem(target.key, '{"value":1}')
    await storage(target.legacyStorageNames![0]).setItem(target.key, '{"value":2}')
    removePersisted(target, { platform: "web", storage } as never)
    await Promise.resolve()
    expect(await storage(target.storage).getItem(target.key)).toBeNull()
    expect(await storage(target.legacyStorageNames![0]).getItem(target.key)).toBeNull()
  })

  test("draft target isolates storage per draft and namespaces keys", () => {
    const a = Persist.draft("draft-a", "prompt")
    const b = Persist.draft("draft-b", "prompt")
    expect(a.key).toBe("draft:prompt")
    expect(a.storage).not.toBe(b.storage)
    expect(a.storage).not.toBe(Persist.workspace("/home/luke/repo", "prompt").storage)
  })

  test("server workspace target preserves local storage and isolates remote storage", () => {
    const local = Persist.serverWorkspace(ServerScope.local, "/home/luke/repo", "prompt")
    const windows = Persist.serverWorkspace("https://windows.example" as ServerScope, "/home/luke/repo", "prompt")
    const debian = Persist.serverWorkspace("https://debian.example" as ServerScope, "/home/luke/repo", "prompt")
    expect(local).toEqual(Persist.workspace("/home/luke/repo", "prompt"))
    expect(windows.storage).not.toBe(local.storage)
    expect(debian.storage).not.toBe(windows.storage)
  })

  test("server global target preserves local key and isolates remote keys", () => {
    expect(Persist.serverGlobal(ServerScope.local, "notification")).toEqual(Persist.global("notification"))
    expect(Persist.serverGlobal("https://debian.example" as ServerScope, "notification")).toEqual({
      storage: "novaclaw.global.dat",
      key: "https://debian.example\0notification",
    })
  })

  test("server global target cannot collide when scope and key contain colons", () => {
    expect(Persist.serverGlobal("a:b" as ServerScope, "c")).not.toEqual(Persist.serverGlobal("a" as ServerScope, "b:c"))
  })
})
