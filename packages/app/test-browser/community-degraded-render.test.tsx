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
import { LanguageContext } from "@/context/language"
import { PlatformProvider } from "@/context/platform"
import { SettingsProvider } from "@/context/settings"
import { CommunityNetwork } from "@/pages/home-screen/community-network"
import { dict as en } from "@/i18n/en"
import { languageStub } from "./language-stub"


const HOME = "/home/tester"
const HTTP = { url: "http://localhost:4096" }
const connection = { type: "http", key: "local", url: HTTP.url, http: HTTP }

type ReadMode = "ok" | "fail" | "empty"

let participationMode: ReadMode = "ok"
let contactsMode: ReadMode = "ok"
let identityMode: ReadMode = "ok"
let storedPath: Record<string, unknown> | undefined = { home: HOME, directory: HOME }

const CONTACTS = [
  { networkID: "nid_alice", petname: "Alice", routes: ["1.2.3.4:443"], blocked: false, addedAt: 1 },
  { networkID: "nid_bob", petname: "Bob", routes: [], blocked: false, addedAt: 2 },
]
const JOINED = {
  participating: true,
  consented: true,
  enabled: true,
  refusals: [],
  answers: { enabled: false, perDay: 5, today: 0 },
}

const serverCtx = {
  get sync() {
    return { data: { path: storedPath, config: {} }, updateConfig: async () => undefined }
  },
  agents: { list: () => [] },
  sdk: {
    server: { http: HTTP },
    client: {
      path: { get: async () => ({ data: storedPath ?? {} }) },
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
  participationMode = "ok"
  contactsMode = "ok"
  identityMode = "ok"
  storedPath = { home: HOME, directory: HOME }
  localStorage.clear()
})

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

function stubFetch() {
  const original = globalThis.fetch
  ;(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : ((input as Request).url ?? String(input))
    if (url.includes("api/community/participation")) {
      if (participationMode === "fail") throw new TypeError("Failed to fetch")
      if (participationMode === "empty")
        return json({ ...JOINED, participating: false, enabled: false, refusals: ["switched_off"] })
      return json(JOINED)
    }
    if (url.includes("api/community/contact")) {
      if (contactsMode === "fail") throw new TypeError("Failed to fetch")
      return json(contactsMode === "empty" ? [] : CONTACTS)
    }
    if (url.includes("global/health")) {
      if (identityMode === "fail") throw new TypeError("Failed to fetch")
      return json({ healthy: true, networkID: "nid_this_instance" })
    }
    if (url.includes("api/community/transport")) return json({ kind: "online", peers: 2 })
    if (url.includes("/history")) return json({ messages: [], hidden: 0, held: 0 })
    if (url.includes("/sync")) return json({ peers: 0, fetched: 0 })
    if (url.includes("api/community/offer/mine")) return json({ servable: true })
    return json([])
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
const has = (selector: string) => document.querySelector(selector) !== null

describe("an unreadable community names itself and never claims you joined", () => {
  test("🔴 FAILED — it says it could not ask, and offers no 'Turn off' for what was never joined", async () => {
    participationMode = "fail"
    mount(() => <CommunityNetwork />)
    await settle()

    expect(has('[data-slot="community-network-unreadable"]')).toBe(true)
    expect(bodyText()).toContain("did not answer when asked whether it has joined")
    expect(bodyText()).toContain("Nothing has been joined, switched on, or announced on your behalf")

    expect(has('[data-slot="community-network-joined"]')).toBe(false)
    expect(bodyText()).not.toContain(en["community.turnOff"]!)
    expect(bodyText()).not.toContain("People you know")

    expect(bodyText()).not.toContain(en["community.consent.accept"]!)

    expect(boundaryFired()).toBe(false)
    expect(appAlive()).toBe(true)
  })

  test("CONTROL — an instance that really has NOT joined still gets the ordinary switched-off screen", async () => {
    participationMode = "empty"
    mount(() => <CommunityNetwork />)
    await settle()

    expect(bodyText()).toContain(en["community.off.turnOn"]!)
    expect(has('[data-slot="community-network-unreadable"]')).toBe(false)
    expect(bodyText()).not.toContain("did not answer when asked whether it has joined")
    expect(has('[data-slot="community-network-joined"]')).toBe(false)
    expect(boundaryFired()).toBe(false)
  })

  test("CONTROL — a joined instance still gets the whole panel, with the way back out", async () => {
    mount(() => <CommunityNetwork />)
    await settle()

    expect(has('[data-slot="community-network-joined"]')).toBe(true)
    expect(bodyText()).toContain(en["community.turnOff"]!)
    expect(has('[data-slot="community-network-unreadable"]')).toBe(false)
    expect(bodyText()).not.toContain("did not answer when asked whether it has joined")
    expect(boundaryFired()).toBe(false)
  })
})

describe("a peer list that failed is not a peer list of nobody", () => {
  test("🔴 FAILED — no count is printed, and the failure is named", async () => {
    contactsMode = "fail"
    mount(() => <CommunityNetwork />)
    await settle()

    expect(bodyText()).toContain("Could not read the people you know")
    expect(bodyText()).not.toContain("People you know (0)")
    expect(bodyText()).not.toContain(en["community.contacts.empty"]!)
    expect(boundaryFired()).toBe(false)
    expect(appAlive()).toBe(true)
  })

  test("CONTROL — a genuinely empty peer list still says so, and still counts zero", async () => {
    contactsMode = "empty"
    mount(() => <CommunityNetwork />)
    await settle()

    expect(bodyText()).toContain("People you know (0)")
    expect(bodyText()).toContain(en["community.contacts.empty"]!)
    expect(bodyText()).not.toContain("Could not read the people you know")
  })

  test("CONTROL — a populated peer list lists the peers", async () => {
    mount(() => <CommunityNetwork />)
    await settle()

    expect(bodyText()).toContain("People you know (2)")
    expect(bodyText()).toContain("Alice")
    expect(bodyText()).toContain("Bob")
    expect(bodyText()).not.toContain("Could not read the people you know")
    expect(bodyText()).not.toContain(en["community.contacts.empty"]!)
  })
})

describe("the key box does not sit on an ellipsis for ever", () => {
  test("🔴 FAILED — it says the key could not be read, and warns against handing it out", async () => {
    identityMode = "fail"
    mount(() => <CommunityNetwork />)
    await settle()

    expect(has('[data-slot="community-key-unreadable"]')).toBe(true)
    expect(bodyText()).toContain("Do not hand out anything from this box")
    expect(bodyText()).not.toContain("nid_this_instance")
  })

  test("CONTROL — a readable key is still shown, with no warning", async () => {
    mount(() => <CommunityNetwork />)
    await settle()

    expect(bodyText()).toContain("nid_this_instance")
    expect(has('[data-slot="community-key-unreadable"]')).toBe(false)
  })
})
