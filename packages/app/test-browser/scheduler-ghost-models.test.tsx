import { testPlatform } from "./lib/test-platform"
import { afterEach, expect, test } from "bun:test"
import { render } from "solid-js/web"
import { MemoryRouter, Route } from "@solidjs/router"
import { DialogProvider } from "@novaclaw/ui/context/dialog"
import { GlobalContext } from "@/context/global"
import { LanguageContext } from "@/context/language"
import { ModelsContext } from "@/context/models"
import { PlatformProvider } from "@/context/platform"
import { ServerContext } from "@/context/server"
import { ServerSyncContext } from "@/context/server-sync"
import { SettingsProvider } from "@/context/settings"
import { SchedulerPanel } from "@/pages/scheduler-panel"
import { dict as en } from "@/i18n/en"
import { languageStub } from "./language-stub"


let dispose: (() => void) | undefined
let restoreFetch: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  document.body.innerHTML = ""
  restoreFetch?.()
  restoreFetch = undefined
})

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

const connection = { type: "http", url: "http://localhost:4096", http: { url: "http://localhost:4096" } }

function mount(models: readonly unknown[]) {
  const original = globalThis.fetch
  ;(globalThis as { fetch: typeof fetch }).fetch = (async (request: RequestInfo | URL) => {
    const url = typeof request === "string" ? request : ((request as Request).url ?? String(request))
    if (url.includes("scheduler/snapshot")) return json({ devices: [], models })
    if (url.includes("api/session/execution")) return json({ data: [] })
    return json({})
  }) as typeof fetch
  restoreFetch = () => {
    ;(globalThis as { fetch: typeof fetch }).fetch = original
  }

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
      agents: { list: () => [] },
    }),
  }
  const syncStub = () => ({
    data: { config: { model: undefined, model_order: [] as string[], models: {} }, path: { directory: "/tmp/models" } },
    session: { data: {} },
    updateConfig: async () => ({}),
    removeConfig: async () => ({}),
    refetchConfig: async () => ({}),
    refetchProviders: async () => ({ models: new Map() }),
  })
  const modelsStub = { list: () => [], remove: () => {}, enabled: () => true, setEnabled: async () => {} }

  const host = document.createElement("div")
  document.body.append(host)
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
                        <DialogProvider>{props.children}</DialogProvider>
                      </ModelsContext.Provider>
                    </ServerSyncContext.Provider>
                  </ServerContext.Provider>
                </GlobalContext.Provider>
              </LanguageContext.Provider>
            </SettingsProvider>
          </PlatformProvider>
        )}
      >
        <Route path="*" component={() => <SchedulerPanel />} />
      </MemoryRouter>
    ),
    host,
  )
}

const settle = async (times = 24) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

test("only models the server marks ASSIGNED get a row", async () => {
  mount([
    { key: "local/alpha", label: "Alpha", assigned: true, officers: [] },
    { key: "local/beta", label: "Beta", assigned: false, officers: [] },
  ])
  await settle()

  const text = document.body.textContent ?? ""
  expect(text).toContain("Alpha")
  expect(text).not.toContain("Beta")
  expect(text).toContain(en["debug.page.scheduler"])
})

test("the retry chip reflects the server's ledger, with its attempt count and reason", async () => {
  mount([
    {
      key: "local/alpha",
      label: "Alpha",
      assigned: true,
      officers: [],
      recovery: { failures: 8, next: Date.now() + 8_000, reason: "ProviderInternal HTTP 500: Endpoint is unavailable" },
    },
  ])
  await settle()

  const text = document.body.textContent ?? ""
  expect(text).toContain("retrying · 8 attempts")
  const chip = document.querySelector('[data-tone="retry"]')
  expect(chip).not.toBeNull()
  expect(chip!.getAttribute("title")).toContain("Endpoint is unavailable")
  expect(chip!.getAttribute("title")).toContain("next probe in")
})

test("a model the server does not mark sick gets no retry chip", async () => {
  mount([{ key: "local/alpha", label: "Alpha", assigned: true, officers: [] }])
  await settle()

  expect(document.querySelector('[data-tone="retry"]')).toBeNull()
})
