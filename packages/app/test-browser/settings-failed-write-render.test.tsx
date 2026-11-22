import { testPlatform } from "./lib/test-platform"
import { afterEach, describe, expect, test } from "bun:test"
import type { JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import { DialogProvider } from "@novaclaw/ui/context/dialog"
import { toasterV2 } from "@novaclaw/ui/v2/toast-v2"
import { GlobalContext } from "@/context/global"
import { LanguageContext } from "@/context/language"
import { PlatformProvider } from "@/context/platform"
import { ServerContext } from "@/context/server"
import { ServerSDKProvider } from "@/context/server-sdk"
import { ServerSyncContext } from "@/context/server-sync"
import { SettingsProvider } from "@/context/settings"
import { useExpertise } from "@/context/expertise"
import { InstancesAccess } from "@/components/settings-v2/instances-access"
import { SettingsPoliciesSection } from "@/components/settings-v2/policies"
import { OfficerRecipes } from "@/components/officer-recipes"
import { dict as en } from "@/i18n/en"
import { languageStub } from "./language-stub"


const t = (key: string) => (en as Record<string, string>)[key] ?? key


let dispose: (() => void) | undefined
let host: HTMLDivElement | undefined
let realFetch: typeof globalThis.fetch | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ""
  toasterV2.clear()
  if (realFetch) globalThis.fetch = realFetch
  realFetch = undefined
  try {
    localStorage.removeItem("settings.v3")
  } catch {
    // A storage-less runtime has nothing to clean up.
  }
})

const Elevate = () => {
  useExpertise().setLevel("advanced")
  return null
}

interface Harness {
  readonly setFail: (value: boolean) => void
  readonly writes: () => number
  readonly config: () => Record<string, unknown>
}

function mount(panel: () => JSX.Element, initial: Record<string, unknown>): Harness {
  const state = { fail: false, writes: 0 }
  const [store, setStore] = createStore<{ config: Record<string, unknown>; path: unknown }>({
    config: initial,
    path: { directory: "/tmp/u49", home: "/home/tester" },
  })

  const sync = () => ({
    data: store,
    updateConfig: async (patch: Record<string, unknown>, options?: { onAccepted?: () => void }) => {
      state.writes += 1
      if (state.fail) throw new Error("instance is restarting")
      options?.onAccepted?.()
      setStore("config", (prev) => ({ ...prev, ...patch }))
      return {}
    },
    refetchConfig: async () => ({}),
  })

  const sdk = { client: { v2: { config: { remove: async () => ({}) } } } }
  const connection = { type: "http", url: "http://localhost:4096", http: { url: "http://localhost:4096" } }
  const globalStub = {
    servers: { list: () => [connection], health: {} },
    ensureServerCtx: () => ({ sdk }),
  }
  const serverStub = { current: connection, key: "srv", setIncomingToken: () => {} }

  host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(
    () => (
      <PlatformProvider value={testPlatform()}>
        <SettingsProvider>
          <LanguageContext.Provider value={languageStub as never}>
            <GlobalContext.Provider value={globalStub as never}>
              <ServerContext.Provider value={serverStub as never}>
                <ServerSDKProvider>
                  <ServerSyncContext.Provider value={sync as never}>
                    <DialogProvider>
                      <Elevate />
                      {panel()}
                    </DialogProvider>
                  </ServerSyncContext.Provider>
                </ServerSDKProvider>
              </ServerContext.Provider>
            </GlobalContext.Provider>
          </LanguageContext.Provider>
        </SettingsProvider>
      </PlatformProvider>
    ),
    host,
  )
  return { setFail: (value) => (state.fail = value), writes: () => state.writes, config: () => store.config }
}

const settle = async (times = 8) => {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === label)

const click = (label: string) => {
  const node = button(label)
  if (!node) throw new Error(`no button labelled "${label}"`)
  node.dispatchEvent(new MouseEvent("click", { bubbles: true }))
}

const typeInto = (selector: string, value: string) => {
  const node = document.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement | null
  if (!node) throw new Error(`no field matching ${selector}`)
  node.value = value
  node.dispatchEvent(new Event("input", { bubbles: true }))
}

const valueOf = (selector: string) => (document.querySelector(selector) as HTMLInputElement | null)?.value
const text = (selector: string) => document.querySelector(selector)?.textContent ?? ""
const editorOpen = () => document.querySelector('[data-component="officer-recipe-editor"]') !== null

const NAME = '[aria-label="Recipe name"]'
const DESCRIPTION = '[aria-label="Recipe description"]'
const MANUAL = '[aria-label="Recipe manual"]'
const ERROR = '[data-component="officer-recipe-editor"]'

const deploy = { name: "deploy", description: "ship it", manual: "ssh prod && ./deploy.sh" }
const backup = { name: "backup", description: "keep it", manual: "restic backup /srv --tag nightly" }

const recipesOf = (config: Record<string, unknown>) =>
  ((config.agents as { theron?: { adhocTools?: (typeof deploy)[] } } | undefined)?.theron?.adhocTools ?? [])

const mountedRecipes = (...initial: (typeof deploy)[]) =>
  mount(
    () => <OfficerRecipes agentID="theron" recipes={() => initial} />,
    { agents: { theron: { adhocTools: initial } } },
  )

describe("Officer recipes: a rename may not delete another recipe", () => {
  test("🔴 renaming `deploy` onto `backup` is REFUSED, and `backup` is still there, intact", async () => {
    const { config, writes } = mountedRecipes(deploy, backup)
    await settle()

    click("Edit")
    await settle()
    expect(valueOf(NAME)).toBe("deploy")

    typeInto(NAME, "backup")
    click("Save recipe")
    await settle()

    expect(text(ERROR)).toContain("Another recipe already answers to that name.")
    expect(editorOpen()).toBe(true)
    expect(writes()).toBe(0)
    const recipes = (config().agents as { theron: { adhocTools: typeof backup[] } }).theron.adhocTools
    expect(recipes.find((r) => r.name === "backup")).toEqual(backup)
    expect(recipes.find((r) => r.name === "deploy")).toEqual(deploy)
  })

  test("CONTROL — the same edit under a free name saves, closes, and keeps both tools", async () => {
    const { config } = mountedRecipes(deploy, backup)
    await settle()

    click("Edit")
    await settle()
    typeInto(NAME, "deploy-v2")
    click("Save recipe")
    await settle()

    expect(editorOpen()).toBe(false)
    const saved = (config().agents as { theron: { adhocTools: typeof backup[] } }).theron.adhocTools
    expect(saved.find((r) => r.name === "backup")).toEqual(backup)
    expect(saved.find((r) => r.name === "deploy-v2")?.manual).toBe(deploy.manual)
  })
})

describe("Officer recipes: a failed save keeps the editor and the draft", () => {
  const manual = "curl -s https://example.invalid/api | jq .items\n".repeat(40)

  test("🔴 the editor stays open, the manual is still in it, and the failure is named on screen", async () => {
    const { setFail, config } = mountedRecipes()
    await settle()
    setFail(true)

    click("Add a recipe")
    await settle()
    typeInto(NAME, "probe")
    typeInto(DESCRIPTION, "asks the probe endpoint")
    typeInto(MANUAL, manual)
    click("Save recipe")
    await settle()

    expect(editorOpen()).toBe(true)
    expect(valueOf(MANUAL)).toBe(manual)
    expect(text(ERROR)).toContain("Could not save the recipe")
    expect((config().agents as { theron: { adhocTools: unknown[] } }).theron.adhocTools ?? []).toEqual([])
  })

  test("CONTROL — the same draft, with the write landing, closes the editor and persists", async () => {
    const { config } = mountedRecipes()
    await settle()

    click("Add a recipe")
    await settle()
    typeInto(NAME, "probe")
    typeInto(DESCRIPTION, "asks the probe endpoint")
    typeInto(MANUAL, manual)
    click("Save recipe")
    await settle()

    expect(editorOpen()).toBe(false)
    expect((config().agents as { theron: { adhocTools: typeof backup[] } }).theron.adhocTools).toEqual([
      { name: "probe", description: "asks the probe endpoint", manual: manual.trim() },
    ])
  })
})

const PEER_NAME = `input[placeholder="${t("settings.instances.peers.name")}"]`
const PEER_URL = `input[placeholder="${t("settings.instances.peers.url")}"]`
const PEER_TOKEN = `input[placeholder="${t("settings.instances.peers.token")}"]`
const TOKEN_BOX = `input[placeholder="${t("settings.instances.access.placeholder")}"]`

describe("Instances: a failed save keeps the secret you pasted", () => {
  const secret = "nc_pat_9f2c41ab77e04c1d8a3b"

  test("🔴 the peer fields survive a rejection, and the panel says so", async () => {
    const { setFail, config } = mount(() => <InstancesAccess />, { instances: [], server: {} })
    await settle()
    setFail(true)

    typeInto(PEER_NAME, "atelier")
    typeInto(PEER_URL, "http://atelier.local:4096")
    typeInto(PEER_TOKEN, secret)
    click(t("settings.instances.peers.add"))
    await settle()

    expect(valueOf(PEER_TOKEN)).toBe(secret)
    expect(valueOf(PEER_NAME)).toBe("atelier")
    expect(text('[data-slot="instances-peer-error"]')).toContain(t("settings.instances.peers.saveFailed"))
    expect(config().instances).toEqual([])
  })

  test("CONTROL — the same Add, landing, clears the fields and stores the peer", async () => {
    const { config } = mount(() => <InstancesAccess />, { instances: [], server: {} })
    await settle()

    typeInto(PEER_NAME, "atelier")
    typeInto(PEER_URL, "http://atelier.local:4096")
    typeInto(PEER_TOKEN, secret)
    click(t("settings.instances.peers.add"))
    await settle()

    expect(valueOf(PEER_TOKEN)).toBe("")
    expect(document.querySelector('[data-slot="instances-peer-error"]')).toBeNull()
    expect(config().instances).toEqual([{ name: "atelier", url: "http://atelier.local:4096", token: secret }])
  })

  test("🔴 a failed access-token save is no longer silent, and the box still holds what was typed", async () => {
    const { setFail, config } = mount(() => <InstancesAccess />, { instances: [], server: {} })
    await settle()
    setFail(true)

    typeInto(TOKEN_BOX, "hunter2-rotated")
    click(t("common.save"))
    await settle()

    expect(text('[data-slot="instances-access-error"]')).toContain(t("settings.instances.access.saveFailed"))
    expect(valueOf(TOKEN_BOX)).toBe("hunter2-rotated")
    expect((config().server as { password?: string }).password).toBeUndefined()
  })

  test("CONTROL — the landing save says nothing and stores the token", async () => {
    const { config } = mount(() => <InstancesAccess />, { instances: [], server: {} })
    await settle()

    typeInto(TOKEN_BOX, "hunter2-rotated")
    click(t("common.save"))
    await settle()

    expect(document.querySelector('[data-slot="instances-access-error"]')).toBeNull()
    expect((config().server as { password?: string }).password).toBe("hunter2-rotated")
  })
})

const POLICY = {
  installed: [
    {
      id: "shell-guard",
      describe: "It reads a shell command before it runs.",
      alwaysOn: true,
      safetyCritical: true,
      enabled: true,
    },
  ],
  requested: [],
  missing: [],
  disabledButRequested: [],
}

const stubPolicyRoutes = () => {
  realFetch = globalThis.fetch
  globalThis.fetch = (async (input: URL | RequestInfo) => {
    const url = String(typeof input === "string" || input instanceof URL ? input : input.url)
    if (url.includes("api/policy")) return new Response(JSON.stringify(POLICY), { status: 200 })
    return new Response("", { status: 404 })
  }) as typeof globalThis.fetch
}

const policySwitch = () =>
  document.querySelector('[data-action="settings-policy-toggle"] [data-slot="switch-control"]') as HTMLElement | null

describe("Policies: a refused toggle is said, not logged", () => {
  test("🔴 the failure is on screen, and nothing about the check has moved", async () => {
    stubPolicyRoutes()
    const { setFail, config } = mount(() => <SettingsPoliciesSection />, {})
    await settle(12)
    const control = policySwitch()
    expect(control).not.toBeNull()

    setFail(true)
    control!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    await settle(12)

    expect(text('[data-slot="settings-policy-toggle-error"]')).toContain("shell-guard")
    expect(text('[data-slot="settings-policy-toggle-error"]')).toContain("instance is restarting")
    expect(config().tool_policy).toBeUndefined()
  })

  test("CONTROL — the landing toggle writes the one id and shows no failure", async () => {
    stubPolicyRoutes()
    const { config } = mount(() => <SettingsPoliciesSection />, {})
    await settle(12)
    policySwitch()!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    await settle(12)

    expect(document.querySelector('[data-slot="settings-policy-toggle-error"]')).toBeNull()
    expect(config().tool_policy).toEqual({ "shell-guard": { enabled: false } })
  })
})

