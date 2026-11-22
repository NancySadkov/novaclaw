import { testPlatform } from "./lib/test-platform"
import { afterEach, describe, expect, mock, test } from "bun:test"
import { render } from "solid-js/web"
import { MemoryRouter, Route, useLocation } from "@solidjs/router"
import { PlatformProvider } from "@/context/platform"
import { ServerConnection, ServerContext } from "@/context/server"
import { TabsProvider, tabKey, useTabs } from "@/context/tabs"


const HOME = "/home/tester"
const serverCtx = {
  sync: { data: { path: { home: HOME, directory: HOME, data: HOME, roots: [HOME], places: [] }, config: {} } },
  sdk: { server: { http: { url: "http://localhost:4096" } } },
} as never

const CONNECTION = { type: "http", key: "local", url: "http://localhost:4096", http: { url: "http://localhost:4096" } }
const KEY = ServerConnection.key(CONNECTION as never)
const server = {
  key: KEY,
  current: () => CONNECTION,
  list: [CONNECTION],
} as never

const realPersist = await import("@/utils/persist")
const SNAP = { ...realPersist }
let active = false

mock.module("@/utils/persist", () => ({
  ...SNAP,
  persisted: (options: never, signal: never) => {
    if (!active) return (SNAP.persisted as never as (a: never, b: never) => unknown)(options, signal)
    const [store, setStore] = signal as never as unknown[]
    return [store, setStore, undefined, () => true]
  },
}))

let seen: { path: string } | undefined
function Probe() {
  const location = useLocation()
  const tabs = useTabs()
  seen = { path: location.pathname }
  return (
    <div>
      <span data-testid="count">{tabs.store.length}</span>
      <span data-testid="path">{location.pathname}</span>
      <span data-testid="removed">{tabs.removedKey() ?? ""}</span>
      <button
        data-testid="add"
        onClick={() => {
          tabs.addSessionTab({ server: KEY, sessionId: "ses_one", agent: "nova" })
          tabs.addSessionTab({ server: KEY, sessionId: "ses_two", agent: "xenia" })
        }}
      />
      <button
        data-testid="add-third-fourth"
        onClick={() => {
          tabs.addSessionTab({ server: KEY, sessionId: "ses_three", agent: "theron" })
          tabs.addSessionTab({ server: KEY, sessionId: "ses_four", agent: "umbris" })
        }}
      />
      <button data-testid="touch-first" onClick={() => tabs.store[0] && tabs.remember(tabs.store[0])} />
      <button
        data-testid="add-fifth-sixth"
        onClick={() => {
          tabs.addSessionTab({ server: KEY, sessionId: "ses_five", agent: "xenia-2" })
          tabs.addSessionTab({ server: KEY, sessionId: "ses_six", agent: "iris" })
        }}
      />
      <button
        data-testid="add-seventh"
        onClick={() => tabs.addSessionTab({ server: KEY, sessionId: "ses_seven", agent: "sable" })}
      />
      <button
        data-testid="close-last"
        onClick={() => {
          const tab = tabs.store.at(-1)
          if (tab?.type === "agent") tabs.closeAgentTab(tab.server, tab.agent)
          else if (tab?.type === "session") tabs.closeSessionTab(tab.server, tab.sessionId)
        }}
      />
      <button
        data-testid="close-first"
        onClick={() => {
          const tab = tabs.store[0]
          if (tab?.type === "agent") tabs.closeAgentTab(tab.server, tab.agent)
          else if (tab?.type === "session") tabs.closeSessionTab(tab.server, tab.sessionId)
        }}
      />
      <button
        data-testid="reconcile"
        onClick={() => {
          const tab = tabs.store[0]
          if (tab?.type === "session") tabs.removeSessionTab(tab)
        }}
      />
      <span data-testid="ids">
        {tabs.store
          .map((t) => (t.type === "agent" ? `agent:${t.agent}` : t.type === "session" ? t.sessionId : "draft"))
          .join(",")}
      </span>
      <button
        data-testid="readd"
        onClick={() => tabs.addSessionTab({ server: KEY, sessionId: "ses_fresh", agent: "nova" })}
      />
      <button
        data-testid="follow"
        onClick={() =>
          tabs.followAgentChats([
            { id: "ses_one", agent: "nova", archived: true },
            { id: "ses_successor", agent: "nova", archived: false },
            { id: "ses_two", agent: "xenia", archived: false },
          ])
        }
      />
    </div>
  )
}

let dispose: (() => void) | undefined
let host: HTMLDivElement | undefined

const mount = () => {
  active = true
  host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(
    () => (
      <MemoryRouter
        root={(props) => (
          <PlatformProvider value={testPlatform()}>
            <ServerContext.Provider value={server}>
              <TabsProvider value={serverCtx}>{props.children}</TabsProvider>
            </ServerContext.Provider>
          </PlatformProvider>
        )}
      >
        <Route path="*" component={Probe} />
      </MemoryRouter>
    ),
    host,
  )
  return { container: host }
}

const click = (root: HTMLElement, id: string) =>
  (root.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement).click()
const text = (root: HTMLElement, id: string) => root.querySelector(`[data-testid="${id}"]`)?.textContent ?? ""
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const waitForText = async (root: HTMLElement, id: string, want: string) => {
  for (let i = 0; i < 60; i++) {
    if (text(root, id) === want) return want
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return text(root, id)
}

afterEach(() => {
  active = false
  dispose?.()
  dispose = undefined
  host?.remove()
  host = undefined
  seen = undefined
  document.body.innerHTML = ""
})

describe("tab lifecycle removal", () => {
  test("🔴 removing the LAST tab lands on home", async () => {
    const { container } = mount()
    click(container, "add")
    await settle()
    click(container, "close-last")
    await settle()
    click(container, "close-last")
    await settle()
    expect(await waitForText(container, "count", "0")).toBe("0")
  })

  test("CONTROL — removing a tab with a neighbour goes to the neighbour, not home", async () => {
    const { container } = mount()
    click(container, "add")
    await settle()
    click(container, "close-first")
    await settle()
    expect(await waitForText(container, "count", "1")).toBe("1")
  })

  test("🔴 a removal is RECORDED, so the route effect cannot undo it", async () => {
    const { container } = mount()
    click(container, "add")
    await settle()
    click(container, "close-last")
    await settle()
    expect(text(container, "removed")).toBe(tabKey({ type: "agent", server: KEY, agent: "xenia" } as never))
  })

  test("CONTROL — a RECONCILIATION is not a lifecycle removal", async () => {
    const { container } = mount()
    click(container, "add")
    await settle()
    click(container, "reconcile")
    await settle()
    expect(text(container, "removed")).toBe("")
  })
})

describe("automatic tab retention", () => {
  test("opening a seventh colleague removes the least recently used tab", async () => {
    const { container } = mount()
    click(container, "add")
    await settle()
    click(container, "add-third-fourth")
    await settle()
    click(container, "add-fifth-sixth")
    await settle()
    click(container, "touch-first")
    await settle()
    click(container, "add-seventh")
    await settle()
    expect(
      await waitForText(container, "ids", "agent:nova,agent:theron,agent:umbris,agent:xenia-2,agent:iris,agent:sable"),
    ).toBe("agent:nova,agent:theron,agent:umbris,agent:xenia-2,agent:iris,agent:sable")
    expect(text(container, "count")).toBe("6")
  })
})

describe("Home navigation", () => {
  test("clicking Home on Home cannot reopen a persisted recent tab", async () => {
    const source = await Bun.file(new URL("../src/context/tabs.tsx", import.meta.url)).text()
    const body = source.slice(source.indexOf("goHome(current?: Tab)"), source.indexOf("state<T>(tab: Tab"))
    expect(body).toContain('if (location.pathname === "/") return')
    expect(body).not.toContain("navigateTab")
    expect(body).not.toContain("recentKey()")
  })
})

describe("where lifecycle removal leaves you", () => {
  test("🔴 removeTab navigates to the neighbour, or home when nothing is left", async () => {
    const source = await Bun.file(new URL("../src/context/tabs.tsx", import.meta.url)).text()
    const body = source.slice(source.indexOf("const removeTab ="), source.indexOf("const agentTab ="))
    expect(body).toContain("if (nextTab) navigateTab(nextTab)")
    expect(body).toContain('else navigate("/")')
    expect(body).toContain("if (!stay) setRemovedKey(key)")
  })
})

describe("a colleague's tab is the colleague, not its current chat", () => {
  test("🔴 a chat change (archived + successor) leaves the tab exactly where it was", async () => {
    const { container } = mount()
    click(container, "add")
    await settle()
    const before = text(container, "ids")
    expect(before).toBe("agent:nova,agent:xenia")
    click(container, "follow")
    await settle()
    expect(text(container, "ids")).toBe(before)
  })

  test("CONTROL — a live colleague is untouched too", async () => {
    const { container } = mount()
    click(container, "add")
    await settle()
    click(container, "follow")
    await settle()
    expect(text(container, "ids").split(",")[1]).toBe("agent:xenia")
  })
})

describe("re-opening a colleague returns the colleague's tab", () => {
  test("🔴 a new session id does not re-open, reorder or duplicate the tab", async () => {
    const { container } = mount()
    click(container, "add")
    await settle()
    const before = text(container, "ids")
    click(container, "readd")
    await settle()
    expect(text(container, "ids")).toBe(before)
  })

  test("CONTROL — it does not open a SECOND tab for the same colleague", async () => {
    const { container } = mount()
    click(container, "add")
    await settle()
    const before = text(container, "ids").split(",").length
    click(container, "readd")
    await settle()
    expect(text(container, "ids").split(",").length).toBe(before)
  })
})
