import { testPlatform } from "./lib/test-platform"
import { afterEach, describe, expect, test } from "bun:test"
import { createEffect, ErrorBoundary, type JSX } from "solid-js"
import { render } from "solid-js/web"
import { MemoryRouter, Route } from "@solidjs/router"
import { DialogProvider } from "@novaclaw/ui/context/dialog"
import { GlobalContext } from "@/context/global"
import { ServerContext } from "@/context/server"
import { ServerSyncContext } from "@/context/server-sync"
import { LanguageContext } from "@/context/language"
import { ModelsContext } from "@/context/models"
import { PlatformProvider } from "@/context/platform"
import { SettingsProvider, type ExpertiseLevel } from "@/context/settings"
import { useExpertise } from "@/context/expertise"
import { ModelsPage } from "@/pages/models"
import { dict as en } from "@/i18n/en"
import { languageStub } from "./language-stub"


let dispose: (() => void) | undefined
let host: HTMLDivElement | undefined
let restoreFetch: (() => void) | undefined
let snapshotMode: "fail" | "empty" = "empty"

afterEach(() => {
  dispose?.()
  dispose = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ""
  restoreFetch?.()
  restoreFetch = undefined
  snapshotMode = "empty"
  localStorage.clear()
})

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

function stubFetch() {
  const original = globalThis.fetch
  ;(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : ((input as Request).url ?? String(input))
    if (url.includes("scheduler/snapshot")) {
      if (snapshotMode === "fail") throw new TypeError("Failed to fetch")
      return json({ devices: [], models: [] })
    }
    if (url.includes("api/session/execution")) return json({ data: [] })
    return json({})
  }) as typeof fetch
  restoreFetch = () => {
    ;(globalThis as { fetch: typeof fetch }).fetch = original
  }
}

const connection = { type: "http", url: "http://localhost:4096", http: { url: "http://localhost:4096" } }
const globalStub = {
  servers: { list: () => [connection] },
  ensureServerCtx: () => ({
    sdk: {
      client: {
        path: { get: async () => ({ data: { directory: "/tmp/models" } }) },
        v2: {
          session: {
            list: async () => ({ data: { data: [], cursor: { next: null } } }),
            active: async () => ({ data: { data: {} } }),
          },
        },
      },
    },
    sync: { data: { path: { directory: "/tmp/models" } } },
  }),
}
const syncStub = () => ({
  data: {
    config: { model: undefined, model_order: [] as string[], providers: {} },
    path: { directory: "/tmp/models" },
  },
  session: { data: {} },
  updateConfig: async () => ({}),
  removeConfig: async () => ({}),
  refetchConfig: async () => ({}),
  refetchProviders: async () => ({ models: new Map() }),
})
const modelsStub = {
  list: () => [] as unknown[],
  remove: () => {},
  enabled: () => true,
  setEnabled: async () => {},
}

function SetExpertise(props: { level: ExpertiseLevel }) {
  const expertise = useExpertise()
  createEffect(() => {
    if (expertise.level() !== props.level) expertise.setLevel(props.level)
  })
  return null
}

function mount(level: ExpertiseLevel) {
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
                      <ModelsContext.Provider value={modelsStub as never}>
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
                      </ModelsContext.Provider>
                    </ServerSyncContext.Provider>
                  </ServerContext.Provider>
                </GlobalContext.Provider>
              </LanguageContext.Provider>
            </SettingsProvider>
          </PlatformProvider>
        )}
      >
        <Route path="*" component={() => <ModelsPage />} />
      </MemoryRouter>
    ),
    host,
  )
}

const settle = async (times = 24) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}
const bodyText = () => document.body.textContent ?? ""
const tabs = () => [...document.querySelectorAll<HTMLElement>("[data-models-tab]")].map((el) => el.dataset.modelsTab)
const clickTab = (name: string) => {
  const tab = document.querySelector<HTMLElement>(`[data-models-tab="${name}"]`)
  expect(tab, `no Models tab named ${name}`).not.toBeNull()
  tab!.click()
}

describe("the Models app's Scheduler tab", () => {
  test("a developer sees Scheduler first and Models second, and still lands on Models", async () => {
    mount("developer")
    await settle()

    expect(tabs()).toEqual(["scheduler", "models"])
    expect(bodyText()).toContain(en["settings.models.empty.title"])
    expect(document.querySelector('[data-panel="scheduler"]')).toBeNull()
  })

  test("the Scheduler tab switches to the moved panel", async () => {
    mount("developer")
    await settle()

    clickTab("scheduler")
    await settle()

    expect(document.querySelector('[data-panel="scheduler"]')).not.toBeNull()
    expect(bodyText()).toContain(en["debug.page.scheduler"])
    expect(bodyText()).toContain("nothing in flight, queued, or recently finished")
    expect(bodyText()).not.toContain(en["settings.models.empty.title"])

    clickTab("models")
    await settle()
    expect(document.querySelector('[data-panel="scheduler"]')).toBeNull()
    expect(bodyText()).toContain(en["settings.models.empty.title"])
  })

  test("a failed snapshot read names itself instead of rendering empty", async () => {
    snapshotMode = "fail"
    mount("developer")
    await settle()

    clickTab("scheduler")
    await settle()

    expect(document.querySelector('[data-panel="scheduler"]')).not.toBeNull()
    expect(bodyText()).toContain("could not be read")
  })

  test("a normal user sees no tab strip — the app is exactly the model list", async () => {
    mount("normal")
    await settle()

    expect(tabs()).toEqual([])
    expect(bodyText()).toContain(en["settings.models.empty.title"])
  })
})
