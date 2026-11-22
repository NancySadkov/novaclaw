import { testPlatform } from "./lib/test-platform"
import { afterEach, expect, test } from "bun:test"
import { Show, createSignal } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { render } from "solid-js/web"
import { DialogProvider } from "@novaclaw/ui/context/dialog"
import { toasterV2 } from "@novaclaw/ui/v2/toast-v2"
import { LanguageContext } from "@/context/language"
import { PlatformProvider } from "@/context/platform"
import { ServerSyncContext } from "@/context/server-sync"
import { SettingsProvider } from "@/context/settings"
import { ModelConfigScreen } from "@/components/settings-v2/dialog-model-config"
import { ToastRegion } from "@/utils/toast"
import { languageStub } from "./language-stub"
import { Schema } from "effect"
import { ConfigProvider } from "@novaclaw/core/config/provider"

let dispose: (() => void) | undefined
const originalMatchMedia = window.matchMedia
afterEach(() => {
  dispose?.()
  document.body.innerHTML = ""
  toasterV2.clear()
  window.matchMedia = originalMatchMedia
})
const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}
const click = (node: Element) => node.dispatchEvent(new MouseEvent("click", { bubbles: true }))
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === name)!
const field = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!
const fill = (name: string, value: string) => {
  const node = field(name)
  node.value = value
  node.dispatchEvent(new Event("input", { bubbles: true }))
}
const choose = async (select: HTMLElement, key: string) => {
  select.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 }),
  )
  await Promise.resolve()
  select.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 }))
  await settle()
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.dataset.key === key)
  expect(option, `option ${key} should be present`).toBeDefined()
  option!.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 }),
  )
  await Promise.resolve()
  option!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 }))
  await settle()
}
const selectText = (select: HTMLElement) =>
  select.querySelector<HTMLElement>('[data-slot="select-v2-value-text"]')?.textContent ?? ""
function merge(target: any, patch: any): any {
  for (const [key, value] of Object.entries(patch))
    target[key] = value && typeof value === "object" && !Array.isArray(value) ? merge(target[key] ?? {}, value) : value
  return target
}
function mount(failRemoval = false, inheritedLimits = false, secondModel?: { id: string; name: string; conc?: number }) {
  const endpoint = "http://localhost:8000/v1"
  let config: any = {
    devices: {
      local: { endpoints: ["http://localhost:8000"], concurrency: 4, locality: "local" },
      ...(secondModel?.conc === undefined
        ? {}
        : { [`localhost:8000/${secondModel.id}`]: { endpoints: [], concurrency: secondModel.conc } }),
    },
    models: {
      test: {
        name: "Test",
        url: endpoint,
        request: { body: { temperature: 0.7, top_p: 0.8, custom: "preserved" } },
        capabilities: { tools: false, input: ["text"], output: ["text"] },
        limit: { context: 65536, output: 8192, images: 3 },
      },
      ...(secondModel === undefined
        ? {}
        : {
            [secondModel.id]: {
              name: secondModel.name,
              url: endpoint,
              capabilities: { input: ["text"], output: ["text"] },
            },
          }),
    },
  }
  if (inheritedLimits) config.models.test.limit = {}
  const catalogDefaults = {
    limit: { context: 65536, output: 8192, images: 3 },
    capabilities: { tools: false, input: ["text"], output: ["text"] },
  }
  const [store, setStore] = createStore({ config: JSON.parse(JSON.stringify(config)) })
  const sync = () => ({
    data: store,
    updateConfig: async (patch: any) => {
      const decoded = patch.models
        ? Object.fromEntries(
            Object.entries(patch.models as Record<string, unknown>).map(([id, entry]) => [
              id,
              Schema.decodeUnknownSync(ConfigProvider.ModelEntry)(entry),
            ]),
          )
        : undefined
      config = merge(config, {
        ...(decoded === undefined ? {} : { models: decoded }),
        ...(patch.devices === undefined ? {} : { devices: patch.devices }),
      })
      const credentials = patch.endpoint_credentials as Record<string, string> | undefined
      if (credentials !== undefined)
        config.endpoint_credentials = Object.fromEntries(
          Object.entries({ ...(config.endpoint_credentials ?? {}), ...credentials }).filter(
            ([, value]) => value !== "",
          ),
        )
      setStore("config", reconcile(JSON.parse(JSON.stringify(config))))
    },
    removeConfig: async (paths: string[][]) => {
      if (failRemoval) throw new Error("deletion refused")
      for (const path of paths) {
        let node = config
        for (const key of path.slice(0, -1)) node = node?.[key]
        if (node) delete node[path.at(-1)!]
      }
      setStore("config", reconcile(JSON.parse(JSON.stringify(config))))
    },
  })
  const [configured, setConfigured] = createSignal(false)
  const Open = () => (
    <>
      <button onClick={() => setConfigured(true)}>Configure test</button>
      <Show when={configured()}>
        <ModelConfigScreen
          defaults={inheritedLimits ? catalogDefaults : undefined}
          providerID="localhost:8000"
          modelID="test"
          modelName="Test"
          apiModelID="test"
          providerApi={{ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "http://localhost:8000/v1" }}
          onDismiss={() => setConfigured(false)}
        />
      </Show>
    </>
  )
  const host = document.createElement("div")
  document.body.append(host)
  dispose = render(
    () => (
      <PlatformProvider value={testPlatform()}>
        <SettingsProvider>
          <LanguageContext.Provider value={languageStub as never}>
            <ServerSyncContext.Provider value={sync as never}>
              <DialogProvider>
                <Open />
                <ToastRegion />
              </DialogProvider>
            </ServerSyncContext.Provider>
          </LanguageContext.Provider>
        </SettingsProvider>
      </PlatformProvider>
    ),
    host,
  )
  return Object.assign(() => config.models.test, { config: () => config })
}
test("model settings phone tabs navigate horizontally and retain drafted fields across panels", async () => {
  window.matchMedia = (query: string) => {
    const result = originalMatchMedia.call(window, query)
    if (query === "(min-width: 768px)") Object.defineProperty(result, "matches", { value: false })
    return result
  }
  mount()
  click(button("Configure test"))
  await settle()
  const navigation = document.querySelector<HTMLElement>('nav[role="tablist"]')!
  const tabs = [...navigation.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const panel = document.querySelector<HTMLElement>('[role="tabpanel"]')!
  expect(navigation.getAttribute("aria-orientation")).toBe("horizontal")
  expect(tabs.filter((tab) => tab.tabIndex === 0).length).toBe(1)
  fill("Temperature", "0.3")
  tabs[0]!.focus()
  tabs[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }))
  expect(panel.dataset.activeTab).toBe("sampling")
  expect(document.activeElement).toBe(tabs[1])
  expect(panel.getAttribute("aria-labelledby")).toBe(tabs[1]!.id)
  expect(field("Temperature").value).toBe("0.3")
  tabs[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }))
  expect(panel.dataset.activeTab).toBe("scheduler")
  tabs.at(-1)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }))
  expect(panel.dataset.activeTab).toBe("identity")
  expect(field("Temperature").value).toBe("0.3")
})

test("model edits survive the wire schema, merge store and reopening; defaults delete overrides", async () => {
  const saved = mount()
  click(button("Configure test"))
  await settle()
  expect(field("Temperature").value).toBe("0.7")
  fill("Temperature", "0.3")
  fill("Top-P (nucleus)", "")
  fill("Thinking budget", "512")
  const tool = document.querySelector('input[role="switch"]')!
  click(tool)
  click(button("Save"))
  await settle()
  expect(saved().request.body).toMatchObject({ temperature: 0.3, thinkingBudget: 512, custom: "preserved" })
  expect(saved().request.body.top_p).toBeUndefined()
  expect(saved().capabilities.tools).toBe(true)
  click(button("Configure test"))
  await settle()
  expect(field("Temperature").value).toBe("0.3")
  expect(field("Top-P (nucleus)").value).toBe("")
  fill("Temperature", "")
  fill("Thinking budget", "")
  click(button("Save"))
  await settle()
  expect(saved().request.body).toEqual({ custom: "preserved" })
})
test("a refused default deletion keeps the form open and reports failure", async () => {
  const saved = mount(true)
  click(button("Configure test"))
  await settle()
  fill("Temperature", "")
  click(button("Save"))
  await settle()
  expect(saved().request.body.temperature).toBe(0.7)
  expect(field("Temperature")).not.toBeNull()
  expect(document.body.textContent).toContain("deletion refused")
})

test("unrelated model edits preserve inherited limits and retire connection-attempt overrides", async () => {
  const saved = mount(false, true)
  click(button("Configure test"))
  await settle()
  fill("Temperature", "0.4")
  click(button("Save"))
  await settle()
  expect(saved().limit).toEqual({})
  expect(saved().retry).toBeUndefined()
})

test("model class and prefix-cache lifetime survive save and reopening", async () => {
  const saved = mount()
  click(button("Configure test"))
  await settle()
  await choose(document.querySelector<HTMLElement>('[data-action="settings-model-taxonomy"]')!, "smart")
  const switches = document.querySelectorAll('input[role="switch"]')
  expect(switches).toHaveLength(3)
  click(switches[1]!)
  fill("Prefix lifetime (minutes)", "7")
  click(button("Save"))
  await settle()
  expect(saved().taxonomy).toBe("smart")
  expect(saved().prefixCache).toEqual({ enabled: true, ttlMinutes: 7 })

  click(button("Configure test"))
  await settle()
  expect(selectText(document.querySelector<HTMLElement>('[data-action="settings-model-taxonomy"]')!)).toBe("Smart")
  expect(field("Prefix lifetime (minutes)").value).toBe("7")
})

test("a prefill-ceiling override round-trips onto the model's own row and clears back to inherit", async () => {
  const saved = mount()
  click(button("Configure test"))
  await settle()
  expect(field("Prefill timeout (seconds)").value).toBe("")
  fill("Prefill timeout (seconds)", "900")
  click(button("Save"))
  await settle()
  expect(saved.config().devices["localhost:8000/test"]).toMatchObject({ prefillTimeoutMs: 900_000 })
  expect(saved.config().devices.local.prefillTimeoutMs).toBeUndefined()
  expect(saved.config().devices.local.concurrency).toBe(4)

  click(button("Configure test"))
  await settle()
  expect(field("Prefill timeout (seconds)").value).toBe("900")
  fill("Prefill timeout (seconds)", "")
  click(button("Save"))
  await settle()
  expect(saved.config().devices["localhost:8000/test"]).toBeUndefined()
})

test("a stickiness override is stored on the model's own row, leaving the shared row alone", async () => {
  const saved = mount()
  click(button("Configure test"))
  await settle()
  fill("Time slice (seconds)", "30")
  click(button("Save"))
  await settle()
  expect(saved.config().devices["localhost:8000/test"]).toMatchObject({ minRunMs: 30_000 })
  expect(saved.config().devices.local.minRunMs).toBeUndefined()
})

test("the scheduler tab totals what sibling models claim on the same endpoint", async () => {
  const saved = mount(false, false, { id: "other", name: "Other", conc: 2 })
  click(button("Configure test"))
  await settle()
  expect(document.body.textContent).toContain("Other · 2 slots")
  expect(saved.config().devices.local.concurrency).toBe(4)
})

test("the endpoint round-trips onto the MODEL's own url and clears back to none", async () => {
  const saved = mount()
  click(button("Configure test"))
  await settle()
  expect(field("API path").value).toBe("http://localhost:8000/v1")
  fill("API path", "http://localhost:8001/v1")
  click(button("Save"))
  await settle()
  expect(saved().api).toMatchObject({
    id: "test",
    type: "aisdk",
    package: "@ai-sdk/openai-compatible",
    url: "http://localhost:8001/v1",
  })
  expect(saved().url).toBe("http://localhost:8001/v1")

  click(button("Configure test"))
  await settle()
  expect(field("API path").value).toBe("http://localhost:8001/v1")
  fill("API path", "")
  click(button("Save"))
  await settle()
  await settle()
  expect(saved().url).toBeUndefined()
  expect(saved().api).toMatchObject({ id: "test" })
  expect((saved().api as { package?: string }).package).toBeUndefined()
})

test("the endpoint key round-trips through endpoint_credentials and clears back to no key", async () => {
  const saved = mount()
  click(button("Configure test"))
  await settle()
  expect(field("API key").value).toBe("")
  fill("API key", "sk-test-endpoint")
  click(button("Save"))
  await settle()
  expect(saved.config().endpoint_credentials["http://localhost:8000/v1"]).toBe("sk-test-endpoint")
  expect(saved().request.body.apiKey).toBeUndefined()

  click(button("Configure test"))
  await settle()
  expect(field("API key").value).toBe("sk-test-endpoint")
  fill("API key", "")
  click(button("Save"))
  await settle()
  expect(saved.config().endpoint_credentials["http://localhost:8000/v1"]).toBeUndefined()
})

test("saving a duplicate display name is refused and keeps the stored name", async () => {
  const saved = mount(false, false, { id: "other", name: "Taken" })
  click(button("Configure test"))
  await settle()
  fill("Model name", "taken")
  click(button("Save"))
  await settle()
  expect(saved().name).toBe("Test")
  expect(document.body.textContent).toContain("already called")
})

test("the class picker starts on Usual and offers exactly the four classes", async () => {
  mount()
  click(button("Configure test"))
  await settle()
  const select = document.querySelector<HTMLElement>('[data-action="settings-model-taxonomy"]')!
  expect(selectText(select)).toBe("Usual")
  select.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, pointerType: "mouse" }))
  await Promise.resolve()
  select.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, pointerType: "mouse" }))
  await settle()
  expect(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((item) => item.textContent?.trim()),
  ).toEqual(["Smart", "Usual", "Fast", "Special"])
})

test("every field's explanation is behind a `?` beside its NAME, not a paragraph under it", async () => {
  mount()
  click(button("Configure test"))
  await settle()
  const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="settings-v2-row-title"]')]
  expect(rows.length).toBeGreaterThan(4)
  for (const title of rows) expect(title.querySelector('[data-slot="settings-explain"]')).not.toBeNull()
  expect(document.querySelectorAll('[data-slot="settings-v2-row-description"]')).toHaveLength(0)

  const first = document.querySelector<HTMLElement>('[data-slot="settings-explain"]')!
  expect(first.getAttribute("aria-label")).toBe("API path")
  first.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true, pointerId: 1, pointerType: "mouse" }))
  await settle()
  const panel = document.querySelector<HTMLElement>('[data-component="info-popover-v2"]')
  expect(panel?.textContent).toContain("The endpoint Nova connects to.")
  expect(panel?.textContent).toContain("Shared by every model from this provider, not just this one.")
})

test("device slots round-trip onto the model's own row, leaving the shared row alone", async () => {
  const saved = mount()
  click(button("Configure test"))
  await settle()
  expect(field("Slots").value).toBe("")
  fill("Slots", "6")
  click(button("Save"))
  await settle()
  expect(saved.config().devices["localhost:8000/test"]).toMatchObject({ concurrency: 6 })
  expect(saved.config().devices.local).toEqual({
    endpoints: ["http://localhost:8000"],
    concurrency: 4,
    locality: "local",
  })
})

test("🔴 API type round-trips onto the MODEL's api, and inherit removes the override", async () => {
  const saved = mount()
  click(button("Configure test"))
  await settle()
  const select = document.querySelector<HTMLElement>('[data-action="settings-model-api-type"]')!
  expect(selectText(select)).toBe("Same as provider")

  await choose(select, "@ai-sdk/openai")
  click(button("Save"))
  await settle()
  expect(saved().api).toMatchObject({ id: "test", type: "aisdk", package: "@ai-sdk/openai" })
  expect(saved().url).toBe("http://localhost:8000/v1")

  click(button("Configure test"))
  await settle()
  const reopened = document.querySelector<HTMLElement>('[data-action="settings-model-api-type"]')!
  expect(selectText(reopened)).toBe("OpenAI")
  await choose(reopened, "inherit")
  click(button("Save"))
  await settle()
  expect(saved().api).toMatchObject({ id: "test", package: "@ai-sdk/openai-compatible" })
  expect((saved().api as { package?: string }).package).not.toBe("@ai-sdk/openai")
})

test("Named speakers is off until switched on, saves with the model, and reopens as it was left", async () => {
  const saved = mount()
  click(button("Configure test"))
  await settle()
  const named = () => document.querySelector<HTMLElement>('[data-action="settings-model-named-speakers"]')!
  const input = () => (named().matches("input") ? named() : named().querySelector("input")) as HTMLInputElement
  expect(input().checked).toBe(false)
  click(input())
  click(button("Save"))
  await settle()
  expect((saved().request as { body?: Record<string, unknown> } | undefined)?.body?.["namedSpeakers"]).toBe(true)

  click(button("Configure test"))
  await settle()
  expect(input().checked).toBe(true)
  click(input())
  click(button("Save"))
  await settle()
  expect((saved().request as { body?: Record<string, unknown> } | undefined)?.body?.["namedSpeakers"]).toBe(false)
})
