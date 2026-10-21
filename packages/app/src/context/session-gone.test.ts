import { describe, expect, test } from "bun:test"
import { ServerConnection } from "./server"
import { forgetGoneSession, revalidateSessionTabs } from "./session-gone"

describe("forgetGoneSession", () => {
  const server = ServerConnection.Key.make("http://sidecar.test")

  test("drops the cached record and closes the tab WITH stay", () => {
    const calls: string[] = []
    const session = {
      forget: (id: string) => calls.push(`forget:${id}`),
    }
    const tabs = {
      removeSessionTab: (tab: { server: string; sessionId: string }) =>
        calls.push(`close:${tab.server}/${tab.sessionId}`),
    }

    forgetGoneSession({ session, tabs, server, sessionID: "ses_gone" })

    expect(calls).toEqual([`forget:ses_gone`, `close:${server}/ses_gone`])
  })

  test("names the tab by the server it was opened on, not the one that failed", () => {
    const closed: Array<{ server: string; sessionId: string }> = []
    const other = ServerConnection.Key.make("http://elsewhere.test")
    forgetGoneSession({
      session: { forget: () => {} },
      tabs: { removeSessionTab: (tab) => closed.push(tab) },
      server: other,
      sessionID: "ses_gone",
    })
    expect(closed).toEqual([{ server: other, sessionId: "ses_gone" }])
  })
})

describe("revalidateSessionTabs", () => {
  const server = ServerConnection.Key.make("http://sidecar.test")
  const other = ServerConnection.Key.make("http://elsewhere.test")

  const tabs = (
    store: Array<{ type: string; server: ServerConnection.Key; sessionId: string; agent?: string; worker?: boolean }>,
    ready = true,
  ) => {
    const closed: Array<{ server: string; sessionId: string }> = []
    return {
      closed,
      ready: () => ready,
      store,
      removeSessionTab: (tab: { server: string; sessionId: string }) => closed.push(tab),
    }
  }

  test("asks only this server's session tabs, and retires the ones the server no longer has", async () => {
    const store = tabs([
      { type: "session", server, sessionId: "live" },
      { type: "session", server, sessionId: "deleted" },
      { type: "session", server: other, sessionId: "elsewhere" },
      { type: "draft", server, sessionId: "" },
    ])
    const asked: Array<readonly string[]> = []
    const forgotten: string[] = []

    const gone = await revalidateSessionTabs({
      session: {
        revalidate: async (ids) => {
          asked.push(ids)
          return ["deleted"]
        },
        forget: (id) => forgotten.push(id),
      },
      tabs: store,
      server,
    })

    expect(asked).toEqual([["live", "deleted"]])
    expect(gone).toEqual(["deleted"])
    expect(forgotten).toEqual(["deleted"])
    expect(store.closed).toEqual([{ server, sessionId: "deleted" }])
  })

  test("a colleague's gone chat does not retire the colleague's tab", async () => {
    const store = tabs([
      { type: "session", server, sessionId: "ses_daedalus", agent: "daedalus" },
      { type: "session", server, sessionId: "anon" },
    ])
    const forgotten: string[] = []
    const gone = await revalidateSessionTabs({
      session: {
        revalidate: async () => ["ses_daedalus", "anon"],
        forget: (id) => forgotten.push(id),
      },
      tabs: store,
      server,
    })
    expect(gone).toEqual(["ses_daedalus", "anon"])
    expect(forgotten).toEqual(["anon"])
    expect(store.closed).toEqual([{ server, sessionId: "anon" }])
  })

  test("an un-hydrated strip validates nothing", async () => {
    let asked = 0
    const gone = await revalidateSessionTabs({
      session: {
        revalidate: async () => {
          asked++
          return []
        },
        forget: () => {},
      },
      tabs: tabs([{ type: "session", server, sessionId: "live" }], false),
      server,
    })
    expect(gone).toEqual([])
    expect(asked).toBe(0)
  })

  test("a revalidation that rejects retires nothing and does not reject the barrier", async () => {
    const store = tabs([{ type: "session", server, sessionId: "live" }])
    const gone = await revalidateSessionTabs({
      session: {
        revalidate: async () => {
          throw new Error("reconnect recovery failed")
        },
        forget: () => {},
      },
      tabs: store,
      server,
    })
    expect(gone).toEqual([])
    expect(store.closed).toEqual([])
  })
})
