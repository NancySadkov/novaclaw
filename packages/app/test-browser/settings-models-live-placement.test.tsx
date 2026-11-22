import { testPlatform } from "./lib/test-platform"
import { afterEach, expect, test } from "bun:test"
import { render } from "solid-js/web"
import { DialogProvider } from "@novaclaw/ui/context/dialog"
import { GlobalContext } from "@/context/global"
import { LanguageContext } from "@/context/language"
import { ModelsContext } from "@/context/models"
import { PlatformProvider } from "@/context/platform"
import { ServerContext } from "@/context/server"
import { ServerSyncContext } from "@/context/server-sync"
import { SettingsProvider } from "@/context/settings"
import { SettingsModelsV2 } from "@/components/settings-v2/models"
import { dict as en } from "@/i18n/en"
import { languageStub } from "./language-stub"


const model = (id: string, name: string, released: number) => ({
  id,
  name,
  api: { id },
  limit: { context: 131072, output: 8192 },
  variants: [] as unknown[],
  time: { released },
  capabilities: { tools: true, input: ["text"], output: ["text"] },
  provider: { id: "local", name: "Local", api: "openai" },
})

const MODELS = [model("alpha", "Alpha", 2), model("beta", "Beta", 1)]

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

const SNAPSHOT = [
  {
    deviceKey: "local/alpha",
    concurrency: 1,
    minRunMs: 0,
    inFlightInteractive: [],
    inFlightBatch: ["ses_1"],
    waiting: [],
    inFlightHoldMs: {},
    queue: ["ses_1"],
  },
]

const OPAQUE_SNAPSHOT = [{ ...SNAPSHOT[0], deviceKey: "spark" }]

function stubFetch(mode: "placed" | "opaque" | "fail") {
  const original = globalThis.fetch
  ;(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : ((input as Request).url ?? String(input))
    if (url.includes("scheduler/snapshot")) {
      if (mode === "fail") throw new TypeError("Failed to fetch")
      return json({ devices: mode === "opaque" ? OPAQUE_SNAPSHOT : SNAPSHOT, models: [] })
    }
    return json({})
  }) as typeof fetch
  restoreFetch = () => {
    ;(globalThis as { fetch: typeof fetch }).fetch = original
  }
}

function mount(mode: "placed" | "opaque" | "fail") {
  stubFetch(mode)
  const sessionData = {
    info: { ses_1: { id: "ses_1", agent: "geryon", model: { providerID: "local", id: "beta" } } },
    session_status: { ses_1: { type: "busy" } },
    session_working: (id: string) => id === "ses_1",
    session_live: (id: string) => (id === "ses_1" ? { tps: 12, approxTokens: 120 } : undefined),
  }
  const connection = { type: "http", url: "http://localhost:4096", http: { url: "http://localhost:4096" } }
  const globalStub = {
    servers: { list: () => [connection] },
    ensureServerCtx: () => ({
      sdk: { client: { path: { get: async () => ({ data: { directory: "/tmp/models" } }) } } },
      sync: { data: { path: { directory: "/tmp/models" } } },
      agents: { list: () => [] },
    }),
  }
  const sync = () => ({
    data: {
      config: {
        model: "local/beta",
        model_order: [] as string[],
        models: { alpha: { name: "Alpha" }, beta: { name: "Beta" } },
      },
      path: { directory: "/tmp/models" },
    },
    session: { data: sessionData },
  })
  const models = {
    list: () => MODELS,
    remove: () => {},
    enabled: () => true,
    setEnabled: async () => {},
  }

  const host = document.createElement("div")
  document.body.append(host)
  dispose = render(
    () => (
      <PlatformProvider value={testPlatform()}>
        <SettingsProvider>
          <LanguageContext.Provider value={languageStub as never}>
            <GlobalContext.Provider value={globalStub as never}>
              <ServerContext.Provider value={{ current: connection } as never}>
                <ServerSyncContext.Provider value={sync as never}>
                  <ModelsContext.Provider value={models as never}>
                    <DialogProvider>
                      <SettingsModelsV2 />
                    </DialogProvider>
                  </ModelsContext.Provider>
                </ServerSyncContext.Provider>
              </ServerContext.Provider>
            </GlobalContext.Provider>
          </LanguageContext.Provider>
        </SettingsProvider>
      </PlatformProvider>
    ),
    host,
  )
}

const settle = async (times = 24) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const rowFor = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-component="settings-v2-model-sortable"]')].find(
    (row) => row.querySelector(".settings-v2-models-name")?.textContent === name,
  )!
const liveText = (name: string) =>
  rowFor(name).querySelector('[data-slot="settings-v2-models-live"]')?.textContent ?? ""

test("a dead assigned model reads idle while the model that actually served it carries the rate", async () => {
  mount("placed")
  await settle()

  expect(liveText("Beta")).toBe(en["settings.models.live.idle"])
  expect(liveText("Alpha")).toContain("t/s")
  expect(liveText("Alpha")).toContain("1 using")
})

test("an unreadable snapshot degrades to the assignment instead of showing nothing", async () => {
  mount("fail")
  await settle()

  expect(liveText("Beta")).toContain("t/s")
  expect(liveText("Beta")).toContain("1 using")
})

test("a backend the app cannot name claims no model, rather than guessing the pin", async () => {
  mount("opaque")
  await settle()

  expect(liveText("Beta")).toBe(en["settings.models.live.idle"])
  expect(liveText("Alpha")).toBe(en["settings.models.live.idle"])
})
