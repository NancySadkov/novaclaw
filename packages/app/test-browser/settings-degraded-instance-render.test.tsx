import { testPlatform } from "./lib/test-platform"
import { afterEach, describe, expect, test } from "bun:test"
import { ErrorBoundary, type JSX } from "solid-js"
import { render } from "solid-js/web"
import { DialogProvider } from "@novaclaw/ui/context/dialog"
import { GlobalContext } from "@/context/global"
import { ServerContext } from "@/context/server"
import { ServerSyncContext } from "@/context/server-sync"
import { LanguageContext } from "@/context/language"
import { PlatformProvider } from "@/context/platform"
import { SettingsProvider } from "@/context/settings"
import { NovaHealthBoard } from "@/components/settings-v2/nova-health"
import { dict as en } from "@/i18n/en"
import { languageStub } from "./language-stub"
import { NotificationContext } from "@/context/notification"


const interpolate = (text: string, params?: Record<string, unknown>) =>
  params === undefined ? text : text.replace(/{{(\w+)}}/g, (whole, key) => String(params[key] ?? whole))


const DIRECTORY = "/tmp/workshop"
const HOME = "/home/tester"

const DIAGNOSIS = {
  overall: "ok",
  headline: "Two checks, nothing to do.",
  signals: [{ id: "database", label: "Database", status: "ok" }],
}
const DIAGNOSIS_EMPTY = { overall: "ok", headline: "Nothing to report.", signals: [] }

const PROJECT = {
  kind: "project",
  root: DIRECTORY,
  file: `${DIRECTORY}/novaclaw.json`,
  name: "Workshop",
  permissionRules: 0,
  permissions: [],
  exclude: [],
}
const PROJECT_NONE = { kind: "none" }

type Mode = "reject" | "http500" | "ok" | "empty"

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
})

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

function stubFetch(target: "api/diagnosis" | "api/project", mode: Mode) {
  const original = globalThis.fetch
  ;(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : ((input as Request).url ?? String(input))
    if (url.includes(target)) {
      if (mode === "reject") throw new TypeError("Failed to fetch")
      if (mode === "http500") return new Response("boom", { status: 500 })
      if (target === "api/diagnosis") return json(mode === "empty" ? DIAGNOSIS_EMPTY : DIAGNOSIS)
      return json(mode === "empty" ? PROJECT_NONE : PROJECT)
    }
    if (url.includes("shell/status")) return json({ ok: true, shell: "bash" })
    if (url.includes("permission/saved")) return json({ data: [] })
    if (url.includes("api/project")) return json(PROJECT)
    if (url.includes("api/diagnosis")) return json(DIAGNOSIS)
    return json({})
  }) as typeof fetch
  restoreFetch = () => {
    ;(globalThis as { fetch: typeof fetch }).fetch = original
  }
}

function mount(panel: () => JSX.Element) {
  host = document.createElement("div")
  document.body.appendChild(host)
  const connection = { type: "http", url: "http://localhost:4096", http: { url: "http://localhost:4096" } }
  const globalStub = { servers: { list: () => [connection] }, ensureServerCtx: () => ({}) }
  const syncStub = () => ({ data: { path: { directory: DIRECTORY, home: HOME } } })

  dispose = render(
    () => (
      <PlatformProvider value={testPlatform()}>
        <SettingsProvider>
          <LanguageContext.Provider value={languageStub as never}>
            <GlobalContext.Provider value={globalStub as never}>
              <ServerContext.Provider value={{ current: connection } as never}>
                <ServerSyncContext.Provider value={syncStub as never}>
                  <NotificationContext.Provider value={{ history: { recent: () => [] } } as never}>
                    <DialogProvider>
                      {/* ⚠️ The fallback REPORTS the error rather than just marking that one fired.
                          A boundary that says only "something threw" makes the next regression here
                          a bisect; naming the throw makes it a read. */}
                      <ErrorBoundary
                        fallback={(error: unknown) => (
                          <div data-slot="probe-boundary">the whole application is gone: {String(error)}</div>
                        )}
                      >
                        <div data-slot="probe-app">the rest of the application</div>
                        {panel()}
                      </ErrorBoundary>
                    </DialogProvider>
                  </NotificationContext.Provider>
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

const settle = async (times = 6) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const bodyText = () => document.body.textContent ?? ""
const boundaryFired = () => document.querySelector('[data-slot="probe-boundary"]') !== null
const appAlive = () => document.querySelector('[data-slot="probe-app"]') !== null

const UNREACHABLE = en["settings.health.unreachable"]

describe("the health board survives the instance it is diagnosing", () => {
  test("an unreachable instance is NAMED, and the surrounding app is still mounted", async () => {
    stubFetch("api/diagnosis", "reject")
    mount(() => <NovaHealthBoard />)
    await settle()

    expect(bodyText()).toContain(UNREACHABLE)
    expect(boundaryFired()).toBe(false)
    expect(appAlive()).toBe(true)
  })

  test("a 500 from the diagnosis route is the same finding, not a crash", async () => {
    stubFetch("api/diagnosis", "http500")
    mount(() => <NovaHealthBoard />)
    await settle()

    expect(bodyText()).toContain(UNREACHABLE)
    expect(boundaryFired()).toBe(false)
  })

  test("a healthy instance renders its headline and its signals, unchanged", async () => {
    stubFetch("api/diagnosis", "ok")
    mount(() => <NovaHealthBoard />)
    await settle()

    expect(bodyText()).toContain(DIAGNOSIS.headline)
    expect(bodyText()).toContain("Database")
    expect(bodyText()).not.toContain(UNREACHABLE)
    expect(boundaryFired()).toBe(false)
  })

  test("a successful answer with NO signals is an empty board, never a failed one", async () => {
    stubFetch("api/diagnosis", "empty")
    mount(() => <NovaHealthBoard />)
    await settle()

    expect(bodyText()).toContain(DIAGNOSIS_EMPTY.headline)
    expect(bodyText()).not.toContain(UNREACHABLE)
    expect(boundaryFired()).toBe(false)
  })
})


