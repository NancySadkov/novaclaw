import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createDirSyncContext } from "./directory-sync"

const sessionInFolder = { id: "ses_lacedaemon", location: { directory: "/repo/nes-doom" } }

const serverSync = {
  child: () => [{ session: [], path: { directory: "/repo/llm" } }, () => undefined],
  session: {
    get: (sessionID: string) => (sessionID === sessionInFolder.id ? sessionInFolder : undefined),
    remember: () => undefined,
    sync: async () => undefined,
    diff: async () => undefined,
    todo: async () => undefined,
    data: {},
  },
} as unknown as Parameters<typeof createDirSyncContext>[1]

describe("directory-scoped session lookup", () => {
  test("🔴 a chat is found by its id even when the route's folder is another one", () => {
    const context = createRoot(() => createDirSyncContext("/repo/llm", serverSync))

    expect(context.session.get(sessionInFolder.id) as unknown).toBe(sessionInFolder)
  })

  test("an unknown chat id is still absent", () => {
    const context = createRoot(() => createDirSyncContext("/repo/llm", serverSync))

    expect(context.session.get("ses_missing")).toBeUndefined()
  })
})
