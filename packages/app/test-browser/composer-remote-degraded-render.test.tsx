import { afterEach, beforeAll, describe, expect, mock, test } from "bun:test"
import { ErrorBoundary } from "solid-js"
import { render } from "solid-js/web"
import * as realLanguage from "@/context/language"
import * as realTabs from "@/context/tabs"
import * as realUseProviders from "@/hooks/use-providers"
import * as realGlobal from "@/context/global"
import * as realLayout from "@/context/layout"
import * as realLocal from "@/context/local"
import * as realServer from "@/context/server"
import * as realSdk from "@/context/sdk"
import * as realServerSdk from "@/context/server-sdk"
import * as realSync from "@/context/sync"
import * as realSessionView from "@/pages/session/use-session-view"
import * as realSettingsNavigation from "@/components/settings-navigation"
import * as realDirectoryPicker from "@/components/directory-picker"
import * as realSolidQuery from "@/utils/query"
import { dict as en } from "@/i18n/en"


const SNAP = {
  language: { ...realLanguage },
  tabs: { ...realTabs },
  useProviders: { ...realUseProviders },
  global: { ...realGlobal },
  layout: { ...realLayout },
  local: { ...realLocal },
  server: { ...realServer },
  sdk: { ...realSdk },
  serverSdk: { ...realServerSdk },
  sync: { ...realSync },
  sessionView: { ...realSessionView },
  settingsNavigation: { ...realSettingsNavigation },
  directoryPicker: { ...realDirectoryPicker },
  solidQuery: { ...realSolidQuery },
}

let active = false

type AnyFn = (...args: never[]) => unknown
const gated = <F extends AnyFn>(stub: F, real: unknown): F =>
  ((...args: Parameters<F>) => (active ? stub(...args) : (real as F)(...args))) as F

const BASE = "http://localhost:4096"
const CONNECTION = { type: "http", url: BASE, http: { url: BASE } }

const ACCOUNTS = [
  {
    account: { id: "a1", driverID: "telegram", label: "Nancy Telegram", enabled: true, settings: {} },
    status: { state: "connected" },
  },
  {
    account: { id: "a2", driverID: "discord", label: "Studio Discord", enabled: true, settings: {} },
    status: { state: "connected" },
  },
]
const DRIVERS = [{ id: "telegram", name: "Telegram", icon: "", auth: "login", settings: [] }]

type Mode = "reject" | "http500" | "ok" | "empty"

let mode: Mode = "ok"
let controller: typeof import("@/pages/session/composer/session-composer-controls")

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

const probeFetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : ((input as Request).url ?? String(input))
  if (url.includes("api/messenger/account")) {
    if (mode === "reject") throw new TypeError("Failed to fetch")
    if (mode === "http500") return new Response("boom", { status: 500 })
    return json(mode === "empty" ? [] : ACCOUNTS)
  }
  if (url.includes("api/messenger/driver")) return json(DRIVERS)
  if (url.includes("api/messenger/binding")) return json([])
  return json({})
}) as typeof fetch

const LANGUAGE = {
  t: (key: string, params?: Record<string, string | number | boolean>) => {
    const value = (en as Record<string, string>)[key]
    if (value === undefined) return key
    return params === undefined
      ? value
      : Object.entries(params).reduce((text, [name, sub]) => text.replaceAll("{{" + name + "}}", String(sub)), value)
  },
  locale: () => "en",
}
const LOCAL = {
  model: { current: () => undefined },
  agent: { current: () => ({ name: "build" }) },
  permissionMode: { current: () => "ask", set: () => {} },
  strict: { current: () => undefined, set: () => {} },
  features: { current: () => undefined, set: () => {} },
  mode: { current: () => undefined, set: () => {} },
}
const LAYOUT = { view: () => ({ reviewPanel: undefined }), tabs: () => [], projects: { list: () => [] } }
const GLOBAL = { ensureServerCtx: () => ({ agents: { list: () => [] }, projects: { list: () => [] } }) }
const SDK = () => ({
  directory: "/repo/main",
  scope: "local",
  client: { v2: { session: { config: async () => ({ error: undefined, data: { data: {} } }) } } },
})
const SERVER_SDK = () => ({ scope: "local", server: CONNECTION, event: { listen: () => () => undefined } })
const SYNC = () => ({ data: { config: {}, agent: [] } })

beforeAll(async () => {
  mock.module("@/utils/query", () => ({
    ...SNAP.solidQuery,
    createQuery: gated(() => ({ isLoading: false, data: undefined }), SNAP.solidQuery.createQuery),
  }))
  mock.module("@/context/language", () => ({
    ...SNAP.language,
    useLanguage: gated(() => LANGUAGE, SNAP.language.useLanguage),
  }))
  mock.module("@/context/tabs", () => ({ ...SNAP.tabs, useTabs: gated(() => ({}), SNAP.tabs.useTabs) }))
  mock.module("@/hooks/use-providers", () => ({
    ...SNAP.useProviders,
    useProviders: gated(() => ({ paid: () => [] }), SNAP.useProviders.useProviders),
  }))
  mock.module("@/context/global", () => ({ ...SNAP.global, useGlobal: gated(() => GLOBAL, SNAP.global.useGlobal) }))
  mock.module("@/context/layout", () => ({ ...SNAP.layout, useLayout: gated(() => LAYOUT, SNAP.layout.useLayout) }))
  mock.module("@/context/local", () => ({ ...SNAP.local, useLocal: gated(() => LOCAL, SNAP.local.useLocal) }))
  mock.module("@/context/server", () => ({
    ...SNAP.server,
    useServer: gated(() => ({ current: CONNECTION, list: [CONNECTION] }), SNAP.server.useServer),
  }))
  mock.module("@/context/sdk", () => ({ ...SNAP.sdk, useSDK: gated(() => SDK, SNAP.sdk.useSDK) }))
  mock.module("@/context/server-sdk", () => ({
    ...SNAP.serverSdk,
    useServerSDK: gated(() => SERVER_SDK, SNAP.serverSdk.useServerSDK),
  }))
  mock.module("@/context/sync", () => ({ ...SNAP.sync, useSync: gated(() => SYNC, SNAP.sync.useSync) }))
  mock.module("@/components/settings-navigation", () => ({
    ...SNAP.settingsNavigation,
    useOfficerMessengerSettings: gated(() => () => undefined, SNAP.settingsNavigation.useOfficerMessengerSettings),
  }))
  mock.module("@/components/directory-picker", () => ({
    ...SNAP.directoryPicker,
    useDirectoryPicker: gated(() => () => undefined, SNAP.directoryPicker.useDirectoryPicker),
  }))
  mock.module("@/pages/session/use-session-view", () => ({
    ...SNAP.sessionView,
    useSessionView: gated(
      (sessionID: () => string | undefined) => ({
        sessionID,
        scope: () => "local",
        directory: () => "/repo/main",
        sessionKey: () => "key",
        record: () => undefined,
        working: () => false,
        persistTarget: (key: string) => key,
      }),
      SNAP.sessionView.useSessionView,
    ),
  }))

  controller = await import("@/pages/session/composer/session-composer-controls")
})

let dispose: (() => void) | undefined
let host: HTMLDivElement | undefined
let restoreFetch: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  active = false
  restoreFetch?.()
  restoreFetch = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ""
})

function mount() {
  const originalFetch = globalThis.fetch
  ;(globalThis as { fetch: typeof fetch }).fetch = probeFetch
  restoreFetch = () => {
    ;(globalThis as { fetch: typeof fetch }).fetch = originalFetch
  }
  active = true
  host = document.createElement("div")
  document.body.appendChild(host)
  const Panel = () => {
    const controls = controller.createPromptInputController({
      sessionID: () => "session-1",
      queryOptions: { agents: () => ({ queryKey: [] }), providers: () => ({ queryKey: [] }) } as never,
    })
    return (
      <div data-slot="composer">
        <span data-slot="remote-availability">
          {(controls().remote as { availability?: string }).availability ?? "absent"}
        </span>
        <span data-slot="remote-accounts">
          {controls()
            .remote.accounts.map((entry) => entry.label)
            .join(",")}
        </span>
      </div>
    )
  }
  dispose = render(
    () => (
      <ErrorBoundary
        fallback={(error: unknown) => (
          <div data-slot="probe-boundary">the whole application is gone: {String(error)}</div>
        )}
      >
        <div data-slot="probe-app">the rest of the application</div>
        <Panel />
      </ErrorBoundary>
    ),
    host,
  )
}

const settle = async (times = 8) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}
const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`)
const boundaryFired = () => slot("probe-boundary") !== null
const appAlive = () => slot("probe-app") !== null
const availability = () => slot("remote-availability")?.textContent ?? ""
const accounts = () => slot("remote-accounts")?.textContent ?? ""

describe("the composer survives a messenger account route that will not answer", () => {
  test("a rejected account fetch leaves the composer AND the surrounding app mounted", async () => {
    mode = "reject"
    mount()
    await settle()

    expect(boundaryFired()).toBe(false)
    expect(appAlive()).toBe(true)
    expect(slot("composer")).not.toBeNull()
    expect(availability()).toBe("failed")
    expect(accounts()).toBe("")
  })

  test("a 500 from the account route is the same finding, not a crash", async () => {
    mode = "http500"
    mount()
    await settle()

    expect(boundaryFired()).toBe(false)
    expect(appAlive()).toBe(true)
    expect(availability()).toBe("failed")
  })

  test("a healthy account route lists the accounts, unchanged", async () => {
    mode = "ok"
    mount()
    await settle()

    expect(boundaryFired()).toBe(false)
    expect(accounts()).toBe("Nancy Telegram,Studio Discord")
    expect(availability()).toBe("ready")
  })

  test("a successful answer with NO accounts is EMPTY, never failed", async () => {
    mode = "empty"
    mount()
    await settle()

    expect(boundaryFired()).toBe(false)
    expect(accounts()).toBe("")
    expect(availability()).toBe("ready")
  })
})
