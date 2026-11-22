import { testPlatform } from "./lib/test-platform"
import { afterEach, describe, expect, test } from "bun:test"
import { createEffect, ErrorBoundary, type JSX } from "solid-js"
import { render } from "solid-js/web"
import { MemoryRouter, Route } from "@solidjs/router"
import { DialogProvider } from "@novaclaw/ui/context/dialog"
import { GlobalContext } from "@/context/global"
import { ServerContext } from "@/context/server"
import { ServerSyncContext } from "@/context/server-sync"
import { ServerSDKProvider } from "@/context/server-sdk"
import { TabsContext } from "@/context/tabs"
import { LanguageContext } from "@/context/language"
import { PlatformProvider } from "@/context/platform"
import { SettingsProvider, type ExpertiseLevel } from "@/context/settings"
import { useExpertise } from "@/context/expertise"
import { RegistryPage, REGISTRY_COPY } from "@/pages/registry"
import { TerminalPage } from "@/pages/terminal"
import { dict as en } from "@/i18n/en"
import { languageStub } from "./language-stub"




const HOME = "/home/tester"
const DIRECTORY = "/home/tester/workshop"
const HTTP = { url: "http://localhost:4096" }
const connection = { type: "http", key: "local", url: HTTP.url, http: HTTP }

type PathMode = "ok" | "reject" | "blank" | "pending"
type ReadMode = "ok" | "fail" | "empty"

let pathMode: PathMode = "ok"
let storedPath: Record<string, unknown> | undefined = { home: HOME, directory: DIRECTORY }
let tablesMode: ReadMode = "ok"
let rowsMode: ReadMode = "ok"

const TABLES = [
  { name: "runtime_setting", rowCount: 3 },
  { name: "session", rowCount: 41 },
]
const ROWS = {
  table: "runtime_setting",
  columns: ["key", "value"],
  rowCount: 2,
  rows: [
    { rowid: 1, values: { key: "theme", value: "nova" } },
    { rowid: 2, values: { key: "locale", value: "en" } },
  ],
}

const boom = () => {
  throw new TypeError("Failed to fetch")
}

const serverCtx = {
  get sync() {
    return { data: { path: storedPath, config: {} }, updateConfig: async () => undefined }
  },
  agents: { list: () => [] },
  sdk: {
    server: { http: HTTP },
    client: {
      path: {
        get: async () => {
          if (pathMode === "reject") return boom()
          if (pathMode === "pending") return await new Promise<never>(() => {})
          if (pathMode === "blank") return { data: {} }
          return { data: { home: HOME, directory: DIRECTORY, data: HOME, roots: [HOME], places: [] } }
        },
      },
      v2: {
        agent: { list: async () => ({ data: { data: [] } }) },
        pty: { list: async () => ({ data: { data: [] } }) },
      },
    },
  },
}

const globalStub = {
  servers: { list: () => [connection] },
  ensureServerCtx: () => serverCtx,
}
const syncStub = () => serverCtx.sync
const tabsStub = { newDraft: () => {}, list: () => [], current: undefined }

let dispose: (() => void) | undefined
let host: HTMLDivElement | undefined
let restoreFetch: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ""
  restoreFetch?.()
  restoreFetch = undefined
  pathMode = "ok"
  storedPath = { home: HOME, directory: DIRECTORY }
  tablesMode = "ok"
  rowsMode = "ok"
  localStorage.clear()
})

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

function stubFetch() {
  const original = globalThis.fetch
  ;(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : ((input as Request).url ?? String(input))
    if (url.includes("registry/tables")) {
      if (tablesMode === "fail") throw new TypeError("Failed to fetch")
      return json(tablesMode === "empty" ? [] : TABLES)
    }
    if (url.includes("registry/rows")) {
      if (rowsMode === "fail") throw new TypeError("Failed to fetch")
      return json(rowsMode === "empty" ? { ...ROWS, rowCount: 0, rows: [] } : ROWS)
    }
    return json({})
  }) as typeof fetch
  restoreFetch = () => {
    ;(globalThis as { fetch: typeof fetch }).fetch = original
  }
}

function SetExpertise(props: { level: ExpertiseLevel }) {
  const expertise = useExpertise()
  createEffect(() => {
    if (expertise.level() !== props.level) expertise.setLevel(props.level)
  })
  return null
}

function mount(page: () => JSX.Element, level: ExpertiseLevel) {
  stubFetch()
  host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(
    () => (
      <MemoryRouter
        root={(props) => (
          <PlatformProvider value={testPlatform()}>
            <SettingsProvider>
              <LanguageContext.Provider value={languageStub as never}>
                <GlobalContext.Provider value={globalStub as never}>
                  <ServerContext.Provider value={{ current: connection, key: "local" } as never}>
                    <ServerSyncContext.Provider value={syncStub as never}>
                      <ServerSDKProvider>
                        <TabsContext.Provider value={tabsStub as never}>
                          <DialogProvider>
                            <SetExpertise level={level} />
                            <ErrorBoundary
                              fallback={(error: unknown) => (
                                <div data-slot="probe-boundary">the whole application is gone: {String(error)}</div>
                              )}
                            >
                              <div data-slot="probe-app">the rest of the application</div>
                              {props.children}
                            </ErrorBoundary>
                          </DialogProvider>
                        </TabsContext.Provider>
                      </ServerSDKProvider>
                    </ServerSyncContext.Provider>
                  </ServerContext.Provider>
                </GlobalContext.Provider>
              </LanguageContext.Provider>
            </SettingsProvider>
          </PlatformProvider>
        )}
      >
        <Route path="*" component={() => page()} />
      </MemoryRouter>
    ),
    host,
  )
}

const settle = async (times = 12) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}
const bodyText = () => document.body.textContent ?? ""
const boundaryFired = () => document.querySelector('[data-slot="probe-boundary"]') !== null
const appAlive = () => document.querySelector('[data-slot="probe-app"]') !== null

const click = (selector: string, why: string) => {
  const element = document.querySelector(selector) as HTMLElement | null
  expect(element, `${why} — no element matched ${selector}`).not.toBeNull()
  element!.click()
}

const typeInto = (selector: string, value: string) => {
  const field = document.querySelector(selector) as HTMLTextAreaElement | null
  expect(field, `nothing to type into: ${selector}`).not.toBeNull()
  field!.value = value
  field!.dispatchEvent(new Event("input", { bubbles: true }))
}

const valueOf = (selector: string) => {
  const field = document.querySelector(selector) as HTMLTextAreaElement | null
  expect(field, `expected a field at ${selector}`).not.toBeNull()
  return field!.value
}


describe("Registry's table rail tells a failed read apart from an empty database", () => {
  test("a failed /registry/tables is NAMED, and the empty-state sentence is withheld", async () => {
    tablesMode = "fail"
    mount(() => <RegistryPage />, "developer")
    await settle()

    expect(bodyText()).toContain(REGISTRY_COPY.tablesFailed)
    expect(bodyText()).not.toContain(REGISTRY_COPY.tablesEmpty)
    expect(boundaryFired()).toBe(false)
    expect(appAlive()).toBe(true)
  })

  test("a successful EMPTY answer is the ordinary empty state, never the failure copy", async () => {
    tablesMode = "empty"
    mount(() => <RegistryPage />, "developer")
    await settle()

    expect(bodyText()).toContain(REGISTRY_COPY.tablesEmpty)
    expect(bodyText()).not.toContain(REGISTRY_COPY.tablesFailed)
    expect(boundaryFired()).toBe(false)
  })

  test("tables render, and neither the empty nor the failure copy appears", async () => {
    mount(() => <RegistryPage />, "developer")
    await settle()

    expect(bodyText()).toContain("runtime_setting")
    expect(bodyText()).not.toContain(REGISTRY_COPY.tablesFailed)
    expect(bodyText()).not.toContain(REGISTRY_COPY.tablesEmpty)
    expect(document.querySelectorAll('[data-component="registry-table"]').length).toBe(TABLES.length)
  })

  test("a failed GET /path becomes the rail's failure, not a rail that never asks", async () => {
    storedPath = undefined
    pathMode = "reject"
    mount(() => <RegistryPage />, "developer")
    await settle()

    expect(bodyText()).toContain(REGISTRY_COPY.tablesFailed)
    expect(bodyText()).not.toContain(REGISTRY_COPY.tablesEmpty)
    expect(bodyText()).not.toContain(REGISTRY_COPY.tablesLoading)
    expect(boundaryFired()).toBe(false)
  })

  test("tables render when the directory came from GET /path, not from the sync store", async () => {
    storedPath = undefined
    mount(() => <RegistryPage />, "developer")
    await settle()

    expect(bodyText()).toContain("runtime_setting")
    expect(bodyText()).not.toContain(REGISTRY_COPY.tablesFailed)
    expect(bodyText()).not.toContain(REGISTRY_COPY.tablesEmpty)
  })

  test("a 200 with no folder is also named — an instance that cannot route is not an empty one", async () => {
    storedPath = undefined
    pathMode = "blank"
    mount(() => <RegistryPage />, "developer")
    await settle()

    expect(bodyText()).toContain(REGISTRY_COPY.tablesFailed)
    expect(bodyText()).not.toContain(REGISTRY_COPY.tablesEmpty)
  })

  test("a read still in flight says it is reading — it does not claim a failure", async () => {
    storedPath = undefined
    pathMode = "pending"
    mount(() => <RegistryPage />, "developer")
    await settle()

    expect(bodyText()).toContain(REGISTRY_COPY.tablesLoading)
    expect(bodyText()).not.toContain(REGISTRY_COPY.tablesFailed)
    expect(bodyText()).not.toContain(REGISTRY_COPY.tablesEmpty)
  })

  test("a failed row read is named in the pane, and does not leave it saying Loading", async () => {
    rowsMode = "fail"
    mount(() => <RegistryPage />, "developer")
    await settle()
    click('[data-component="registry-table"]', "the table rail should have listed a table to open")
    await settle()

    expect(bodyText()).toContain(REGISTRY_COPY.rowsFailed)
    expect(bodyText()).not.toContain("Loading…")
    expect(bodyText()).not.toContain(REGISTRY_COPY.tablesFailed)
    expect(boundaryFired()).toBe(false)
  })
})

describe("Registry's two forms cannot share a draft", () => {
  test("typing in New row, then opening an existing row, leaves each form holding its own text", async () => {
    mount(() => <RegistryPage />, "developer")
    await settle()
    click('[data-component="registry-table"]', "the rail should have listed runtime_setting")
    await settle()

    const addRow = [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("Add row"))
    expect(addRow, "the row pane should offer Add row once a table is open").toBeDefined()
    addRow!.click()
    await settle()
    typeInto('[data-registry-new-column="key"]', "brand-new-key")

    click('[data-component="registry-row"]', "the row pane should have listed a row to open")
    await settle()

    expect(valueOf('[data-registry-new-column="key"]')).toBe("brand-new-key")
    expect(valueOf('[data-registry-column="key"]')).toBe("theme")

    typeInto('[data-registry-column="key"]', "theme-edited")
    await settle()
    expect(valueOf('[data-registry-new-column="key"]')).toBe("brand-new-key")
    expect(valueOf('[data-registry-column="key"]')).toBe("theme-edited")
  })

  test("switching tables takes the insert form with it, and does not point it at the new table", async () => {
    mount(() => <RegistryPage />, "developer")
    await settle()
    const rail = [...document.querySelectorAll('[data-component="registry-table"]')] as HTMLElement[]
    expect(rail.length).toBe(2)
    rail[0]!.click()
    await settle()

    const addRow = [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("Add row"))
    addRow!.click()
    await settle()
    typeInto('[data-registry-new-column="key"]', "half-typed")
    expect(document.querySelector('[data-component="registry-new-row"]')).not.toBeNull()

    rail[1]!.click()
    await settle()
    expect(document.querySelector('[data-component="registry-new-row"]')).toBeNull()

    rail[0]!.click()
    await settle()
    expect(valueOf('[data-registry-new-column="key"]')).toBe("half-typed")
  })
})

describe("Terminal names an unresolvable working directory instead of spinning", () => {
  test("a failed GET /path is NAMED promptly, and the spinner is gone", async () => {
    storedPath = undefined
    pathMode = "reject"
    mount(() => <TerminalPage />, "advanced")
    await settle()

    expect(bodyText()).toContain(en["terminal.unavailable.title"])
    expect(bodyText()).toContain(en["terminal.unavailable.description"])
    expect(bodyText()).not.toContain(en["terminal.loading"])
    expect(document.querySelector('[data-slot="terminal-directory-failed"]')).not.toBeNull()
    expect(boundaryFired()).toBe(false)
    expect(appAlive()).toBe(true)
  })

  test("a 200 with no folder is named too — the instance answered, and has nowhere to run", async () => {
    storedPath = undefined
    pathMode = "blank"
    mount(() => <TerminalPage />, "advanced")
    await settle()

    expect(bodyText()).toContain(en["terminal.unavailable.title"])
    expect(bodyText()).not.toContain(en["terminal.loading"])
  })

  test("a read still in flight says Loading, and does NOT claim the terminal failed", async () => {
    storedPath = undefined
    pathMode = "pending"
    mount(() => <TerminalPage />, "advanced")
    await settle()

    expect(bodyText()).toContain(en["terminal.loading"])
    expect(bodyText()).not.toContain(en["terminal.unavailable.title"])
    expect(boundaryFired()).toBe(false)
  })
})
