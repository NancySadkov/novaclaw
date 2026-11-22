import { testPlatform } from "./lib/test-platform"
import { afterEach, describe, expect, test } from "bun:test"
import { ErrorBoundary, type JSX } from "solid-js"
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
import { SettingsProvider } from "@/context/settings"
import { SettingsTrashV2 } from "@/components/settings-v2/trash"
import { FilesPage } from "@/pages/files"
import { RecipesPage } from "@/pages/recipes"
import { dict as en } from "@/i18n/en"
import { languageStub } from "./language-stub"




const HOME = "/home/tester"
const DIRECTORY = "/home/tester/workshop"
const HTTP = { url: "http://localhost:4096" }
const connection = { type: "http", key: "local", url: HTTP.url, http: HTTP }

type Mode = "fail" | "empty" | "ok"

let target = ""
let mode: Mode = "ok"
const faulty = (name: string) => target === name && mode === "fail"
const blank = (name: string) => target === name && mode === "empty"

const TRASHED = [
  { id: "tr1", originalPath: `${HOME}/quarterly-report.txt`, type: "file", trashedAt: Date.now() - 3_600_000 },
]
const FILE_ROWS = [
  { name: "readme.md", path: "readme.md", absolute: `${DIRECTORY}/readme.md`, type: "file", ignored: false },
]
const NOTE_ROWS = [
  { name: "shopping-list.md", path: "shopping-list.md", absolute: `${HOME}/notes/shopping-list.md`, type: "file", ignored: false },
]
const RECIPE_ROWS = [
  { slug: "hundred-digits", name: "Hundred digits of pi", description: "A Machin-like formula", prompt: "Compute it.", assets: [], builtin: true, updatedAt: 1 },
]

const boom = () => {
  throw new TypeError("Failed to fetch")
}

const serverCtx = {
  sync: {
    data: { path: { home: HOME, directory: DIRECTORY, data: HOME, roots: [HOME], places: [] }, config: {} },
    updateConfig: async () => undefined,
  },
  agents: { list: () => [] },
  sdk: {
    server: { http: HTTP },
    client: {
      path: {
        get: async () => (faulty("path") ? boom() : { data: { home: HOME, directory: DIRECTORY, data: HOME, roots: [HOME], places: [] } }),
      },
      file: {
        list: async () => (faulty("list") ? boom() : { data: blank("list") ? [] : [...FILE_ROWS, ...NOTE_ROWS] }),
        read: async () => ({ data: { type: "text", content: "hello" } }),
      },
      v2: {
        directory: {
          browse: async () => (faulty("list") ? boom() : { data: blank("list") ? [] : [...FILE_ROWS, ...NOTE_ROWS] }),
        },
        agent: { list: async () => ({ data: { data: [] } }) },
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
  target = ""
  mode = "ok"
})

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

function stubFetch() {
  const original = globalThis.fetch
  ;(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : ((input as Request).url ?? String(input))
    if (url.includes("file/trash")) {
      if (faulty("trash")) throw new TypeError("Failed to fetch")
      return json(blank("trash") ? [] : TRASHED)
    }
    if (url.includes("api/recipe")) {
      if (faulty("recipes")) throw new TypeError("Failed to fetch")
      return json(blank("recipes") ? [] : RECIPE_ROWS)
    }
    if (url.includes("api/project")) return json({ kind: "none" })
    return json({})
  }) as typeof fetch
  restoreFetch = () => {
    ;(globalThis as { fetch: typeof fetch }).fetch = original
  }
}

function mount(page: () => JSX.Element) {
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

const settle = async (times = 10) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}
const bodyText = () => document.body.textContent ?? ""
const boundaryFired = () => document.querySelector('[data-slot="probe-boundary"]') !== null
const appAlive = () => document.querySelector('[data-slot="probe-app"]') !== null

interface Viewer {
  readonly title: string
  readonly page: () => JSX.Element
  readonly target: string
  readonly failure: string
  readonly empty: string
  readonly loaded: string
  readonly reveal?: () => void
}

const openFilesTrash = () => {
  const toggle = document.querySelector('[data-slot="files-trash-toggle"]') as HTMLButtonElement | null
  expect(toggle, "the Files Trash toggle is missing — this viewer's panel was never reached").not.toBeNull()
  toggle!.click()
}

const VIEWERS: readonly Viewer[] = [
  {
    title: "Trash",
    page: () => <SettingsTrashV2 />,
    target: "trash",
    failure: en["trash.loadFailed"],
    empty: en["trash.empty"],
    loaded: "quarterly-report.txt",
  },
  {
    title: "Files → the Trash panel",
    page: () => <FilesPage />,
    target: "trash",
    failure: en["files.trashLoadFailed"],
    empty: en["files.trashEmpty"],
    loaded: "quarterly-report.txt",
    reveal: openFilesTrash,
  },
  {
    title: "Recipes",
    page: () => <RecipesPage />,
    target: "recipes",
    failure: "Connection lost — reconnecting.",
    empty: "Your first recipe starts with an idea.",
    loaded: "Hundred digits of pi",
  },
]

for (const viewer of VIEWERS) {
  describe(`${viewer.title} tells a failed listing apart from an empty one`, () => {
    test("a failed read is NAMED, and the surrounding app is still mounted", async () => {
      target = viewer.target
      mode = "fail"
      mount(viewer.page)
      await settle()
      if (viewer.reveal) {
        viewer.reveal()
        await settle()
      }

      expect(bodyText()).toContain(viewer.failure)
      expect(bodyText()).not.toContain(viewer.empty)
      expect(boundaryFired()).toBe(false)
      expect(appAlive()).toBe(true)
    })

    test("a successful EMPTY answer is the ordinary empty state, never the failure copy", async () => {
      target = viewer.target
      mode = "empty"
      mount(viewer.page)
      await settle()
      if (viewer.reveal) {
        viewer.reveal()
        await settle()
      }

      expect(bodyText()).toContain(viewer.empty)
      expect(bodyText()).not.toContain(viewer.failure)
      expect(boundaryFired()).toBe(false)
    })

    test("data renders, and neither the empty nor the failure copy appears", async () => {
      target = viewer.target
      mode = "ok"
      mount(viewer.page)
      await settle()
      if (viewer.reveal) {
        viewer.reveal()
        await settle()
      }

      expect(bodyText()).toContain(viewer.loaded)
      expect(bodyText()).not.toContain(viewer.failure)
      expect(boundaryFired()).toBe(false)
    })
  })
}
