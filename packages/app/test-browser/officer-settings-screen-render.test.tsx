import { testPlatform } from "./lib/test-platform"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { render } from "solid-js/web"
import { MemoryRouter, Route, useNavigate } from "@solidjs/router"
import { DialogProvider } from "@novaclaw/ui/context/dialog"
import { OfficerSettingsScreen } from "@/components/officer-settings-screen"
import { GlobalContext } from "@/context/global"
import { ServerContext } from "@/context/server"
import { ServerSDKProvider } from "@/context/server-sdk"
import { ServerSyncContext } from "@/context/server-sync"
import { ModelsContext } from "@/context/models"
import { TabsContext } from "@/context/tabs"
import { LanguageContext } from "@/context/language"
import { SettingsProvider } from "@/context/settings"
import { PlatformProvider } from "@/context/platform"
import { dict } from "@/i18n/en"


const AGENT = {
  id: "theron",
  name: "Theron",
  title: "Bookkeeper",
  memory: "own" as const,
  model: { providerID: "spark", id: "qwen3.8-27b" },
  config: {},
}

const MODELS = [
  { id: "qwen3.8-27b", name: "Qwen 3.8 27B", provider: { id: "spark" } },
  { id: "holo3.1", name: "Holo 3.1", provider: { id: "local" } },
]

let dispose: (() => void) | undefined

const instanceIsOffline = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch
const networkOutsideTheTest = globalThis.fetch
beforeAll(() => {
  globalThis.fetch = instanceIsOffline
})
afterAll(() => {
  globalThis.fetch = networkOutsideTheTest
})
let host: HTMLDivElement | undefined
const originalMatchMedia = window.matchMedia

afterEach(() => {
  dispose?.()
  dispose = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ""
  window.matchMedia = originalMatchMedia
})

function mount(options: {
  agentID?: string
  agents?: unknown[]
  models?: () => unknown[]
  modelsEnabled?: (key: { providerID: string; modelID: string }) => boolean
  write?: (patch: unknown) => unknown
  remove?: (paths: string[][]) => void
}) {
  host = document.createElement("div")
  document.body.appendChild(host)

  const connection = { url: "http://localhost:4096", http: { url: "http://localhost:4096" } }
  const agentsCache = {
    list: () => options.agents,
    loading: () => options.agents === undefined,
    error: () => undefined,
    refetch: () => {},
  }
  const globalStub = {
    servers: { list: () => [connection] },
    ensureServerCtx: () => ({
      agents: agentsCache,
      sync: { data: { path: {} } },
      sdk: { server: { http: { url: connection.url } }, event: { listen: () => () => {} } },
    }),
  }
  const syncStub = () => ({
    data: { path: { directory: "/tmp/p" }, config: {} },
    session: { data: { info: {} } },
    updateConfig: async (patch: unknown) => options.write?.(patch),
    removeConfig: async (paths: string[][]) => options.remove?.(paths),
  })
  const modelsStub = {
    list: () => options.models?.() ?? MODELS,
    connected: () => true,
    enabled: (key: { providerID: string; modelID: string }) => options.modelsEnabled?.(key) ?? true,
  }
  const languageStub = {
    t: (key: string) => key,
    plural: (group: string) => group,
    locale: () => "en",
    setLocale: () => {},
  }
  const tabsStub = { closeSessionTab: () => {}, store: [] as never[] }

  const SettingsView = () => {
    const navigate = useNavigate()
    return (
      <SettingsProvider>
        <LanguageContext.Provider value={languageStub as never}>
          <GlobalContext.Provider value={globalStub as never}>
            <ServerContext.Provider value={{ current: connection } as never}>
              <ServerSDKProvider>
                <ServerSyncContext.Provider value={syncStub as never}>
                  <ModelsContext.Provider value={modelsStub as never}>
                    <TabsContext.Provider value={tabsStub as never}>
                      <DialogProvider>
                        <button data-action="test-home" onClick={() => navigate("/home")} />
                        <button data-action="test-officer-tab" onClick={() => navigate("/officer")} />
                        <OfficerSettingsScreen
                          agentID={options.agentID ?? "theron"}
                          onDismiss={() => navigate("/back")}
                        />
                      </DialogProvider>
                    </TabsContext.Provider>
                  </ModelsContext.Provider>
                </ServerSyncContext.Provider>
              </ServerSDKProvider>
            </ServerContext.Provider>
          </GlobalContext.Provider>
        </LanguageContext.Provider>
      </SettingsProvider>
    )
  }
  dispose = render(
    () => (
      <PlatformProvider value={testPlatform()}>
        <MemoryRouter>
          <Route path="/" component={SettingsView} />
          <Route path="/back" component={() => <div data-page="back" />} />
          <Route path="/home" component={() => <div data-page="home" />} />
          <Route path="/officer" component={() => <div data-page="officer" />} />
        </MemoryRouter>
      </PlatformProvider>
    ),
    host,
  )
  return host
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const selects = () => [...document.querySelectorAll<HTMLElement>('[data-component="select-v2"]')]
const selectText = (select: HTMLElement) =>
  select.querySelector<HTMLElement>('[data-slot="select-v2-value-text"]')?.textContent ?? ""
const openSelect = async (select: HTMLElement) => {
  select.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 }),
  )
  await Promise.resolve()
  select.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 }))
  await settle()
}
const choose = async (select: HTMLElement, key: string) => {
  await openSelect(select)
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.dataset.key === key)
  expect(option, `option ${key} should be present`).toBeDefined()
  option!.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 }),
  )
  await Promise.resolve()
  option!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 }))
  await settle()
}
const chooseText = async (select: HTMLElement, label: string) => {
  await openSelect(select)
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent?.trim() === label,
  )
  expect(option, `option "${label}" should be present`).toBeDefined()
  option!.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 }),
  )
  await Promise.resolve()
  option!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 }))
  await settle()
}
const backButton = () => document.querySelector<HTMLButtonElement>('[data-action="agent-config-back"]')!
const charterControls = () =>
  document.querySelectorAll('input[type="text"], input:not([type]), textarea, [data-component="select-v2"]').length
const screenText = () => document.body.textContent ?? ""
const labelCount = (key: string) =>
  (screenText().match(new RegExp(`${key.replace(/\./g, "\\.")}\\b`, "g")) ?? []).length

describe("Officer Settings screen renders", () => {
  test("settings tabs use horizontal phone keys, then vertical desktop keys without losing selection", async () => {
    let desktop = false
    let media: MediaQueryList | undefined
    window.matchMedia = (query: string) => {
      const result = originalMatchMedia.call(window, query)
      if (query === "(min-width: 768px)") {
        Object.defineProperty(result, "matches", { configurable: true, get: () => desktop })
        media = result
      }
      return result
    }
    mount({ agents: [AGENT] })
    await settle()

    const navigation = document.querySelector<HTMLElement>('nav[role="tablist"]')!
    const buttons = [...navigation.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    const panel = document.querySelector<HTMLElement>('[role="tabpanel"]')!
    expect(buttons[0]!.textContent).toBe("Stats")
    expect(buttons[1]!.textContent).toBe("Work")
    expect(panel.dataset.activeTab).toBe("work")
    expect(navigation.getAttribute("aria-orientation")).toBe("horizontal")
    expect(buttons.filter((button) => button.tabIndex === 0).length).toBe(1)
    buttons[1]!.focus()
    buttons[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }))
    expect(panel.dataset.activeTab).toBe("capabilities")
    expect(document.activeElement).toBe(buttons[2])
    expect(panel.getAttribute("aria-labelledby")).toBe(buttons[2]!.id)
    expect(buttons[2]!.getAttribute("aria-selected")).toBe("true")

    desktop = true
    media!.dispatchEvent(Object.assign(new Event("change"), { matches: true }))
    expect(navigation.getAttribute("aria-orientation")).toBe("vertical")
    expect(panel.dataset.activeTab).toBe("capabilities")
    buttons[2]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }))
    expect(panel.dataset.activeTab).toBe("profile")
    buttons[3]!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }))
    expect(panel.getAttribute("aria-labelledby")).toBe(buttons.at(-1)!.id)
  })

  test("VR-001 · the governing colleague is edited like any other, minus the three fixed things", async () => {
    const writes: unknown[] = []
    mount({
      agentID: "nova",
      agents: [{ ...AGENT, id: "nova", name: "Nova" }],
      write: (patch) => writes.push(patch),
    })
    await settle()

    expect(screenText()).toContain("agentConfig.governingNote")
    expect(charterControls()).toBeGreaterThan(0)
    expect(labelCount("agentConfig.clone")).toBe(0)
    expect(labelCount("agentConfig.retire")).toBe(0)
    expect(screenText()).toContain("agentConfig.folderGoverning")
    expect({
      pause: document.querySelector('[data-action="agent-pause"]') !== null,
      back: backButton() !== null,
      clearChat: document.querySelector('[data-action="agent-clear-chat"]') !== null,
    }).toEqual({ pause: true, back: true, clearChat: false })
    expect(writes).toEqual([])
    backButton().click()
    await settle()
    expect(document.querySelector('[data-page="back"]')).not.toBeNull()
    expect(writes).toEqual([])
    expect(screenText()).not.toContain("NOTHING was written")
  })

  test("VR-002 · Nova shows its Mode and Goal, landed in goal mode by the shipped default", async () => {
    mount({
      agentID: "nova",
      agents: [{ ...AGENT, id: "nova", name: "Nova", config: { kind: "agent", operationMode: "unattended" } }],
    })
    await settle()

    const work = document.querySelector('[data-section="work"][data-settings-tab="work"]')
    const mode = work?.querySelector<HTMLElement>('[aria-label="agentConfig.posture"]')
    expect(mode).toBeDefined()
    expect(selectText(mode!)).toBe("agentConfig.mode.agent")
    const goal = work?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Goal"]')
    expect(goal !== null).toBe(true)
    expect(work?.textContent).toContain("Goal")
    goal!.value = "Keep the roster staffed."
    goal!.dispatchEvent(new Event("input", { bubbles: true }))
    expect(goal!.value).toBe("Keep the roster staffed.")
  })

  test("officer actions share the header and Pause remains immediately reversible", async () => {
    const writes: unknown[] = []
    mount({ agents: [AGENT], write: (patch) => writes.push(patch) })
    await settle()
    const header = document.querySelector('[data-slot="agent-settings-header"]')
    expect(header !== null).toBe(true)
    for (const action of ["agent-config-back", "agent-pause", "agent-clone", "agent-retire"]) {
      const buttons = document.querySelectorAll(`[data-action="${action}"]`)
      expect(buttons.length).toBe(1)
      expect(header?.contains(buttons[0]!)).toBe(true)
    }
    expect(document.querySelector('[data-action="agent-config-cancel"]')).toBeNull()
    expect(document.querySelector('[data-action="agent-config-save"]')).toBeNull()
    expect(labelCount("agentConfig.close")).toBe(0)
    expect(document.querySelector('[data-action="agent-clear-chat"]') === null).toBe(true)
    document.querySelector<HTMLButtonElement>('[data-action="agent-pause"]')!.click()
    await settle()
    expect(writes).toEqual([{ agents: { theron: { disabled: true } } }])
  })


  test("the restored officer controls each live in their own settings tab", async () => {
    const writes: unknown[] = []
    mount({ agents: [AGENT], write: (patch) => writes.push(patch) })
    await settle()

    const navigation = document.querySelector('nav[aria-label="Officer settings"]')
    expect(navigation?.classList.contains("overflow-x-auto")).toBe(true)
    expect(navigation?.classList.contains("md:flex-col")).toBe(true)
    expect([...navigation!.querySelectorAll("button")].every((button) => button.classList.contains("min-h-10"))).toBe(
      true,
    )

    const mind = document.querySelector('[data-section="model"][data-settings-tab="mind"]')
    expect(mind?.textContent).not.toContain("prompt.features.affective.title")
    expect(mind?.textContent).not.toContain("agentConfig.mode.interactive")
    expect(mind?.textContent).not.toContain("Goal")
    expect(mind?.textContent).not.toContain("agentConfig.superior")
    expect(mind?.textContent).not.toContain("agentConfig.maxToolTimeout")

    const work = document.querySelector('[data-section="work"][data-settings-tab="work"]')
    const mode = work?.querySelector<HTMLElement>('[aria-label="agentConfig.posture"]')
    expect(mode).toBeDefined()
    expect(selectText(mode!)).toBe("agentConfig.mode.interactive")
    expect((work?.querySelector('input[type="radio"]') ?? null) === null).toBe(true)
    expect(work?.textContent).not.toContain("Goal")
    expect(work?.textContent).toContain("agentConfig.unansweredReminders")
    const reminders = work?.querySelector<HTMLInputElement>('[data-field="unanswered-reminders"] input[type="checkbox"]')
    expect(reminders?.checked).toBe(true)
    reminders?.click()
    const interval = work?.querySelector<HTMLInputElement>('input[aria-label="Colleague message interval in minutes"]')
    expect(interval?.value).toBe("60")
    interval!.value = "15"
    interval!.dispatchEvent(new Event("input", { bubbles: true }))
    const capabilities = document.querySelector('[data-section="capabilities"][data-settings-tab="capabilities"]')
    expect(capabilities?.textContent).toContain("agentConfig.maxToolTimeout")
    expect(capabilities?.textContent).toContain("Edits instead of overwriting")
    expect(document.querySelector('[data-section="context"][data-settings-tab="context"]')).not.toBeNull()
    expect(document.querySelector('[data-section="quality"][data-settings-tab="quality"]')).not.toBeNull()
    expect(work?.textContent).not.toContain("Stuck detector")

    expect(document.querySelector('[data-section="strict"][data-settings-tab="quality"]')).not.toBeNull()
    expect(document.querySelector('[data-section="affective"][data-settings-tab="mind"]')).not.toBeNull()
    expect(document.querySelector('[data-section="strict"]')?.textContent).toContain("agentConfig.strict")
    expect(document.querySelector('[data-section="affective"]')?.textContent).toContain("prompt.features.affective.title")
    expect(document.querySelector('[data-section="introspection"]')).toBeNull()

    expect(document.querySelector('[data-section="nudges"][data-settings-tab="nudges"]')).not.toBeNull()
    const messengers = document.querySelector('[data-section="messengers"][data-settings-tab="work"]')
    expect(messengers?.querySelector('[data-section="remote-chat"]')).not.toBeNull()

    const profile = document.querySelector('[data-section="profile"][data-settings-tab="profile"]')
    expect(profile?.textContent).toContain("Import profile")
    expect(profile?.textContent).toContain("Export profile")
    expect(profile?.querySelector('[data-action="agent-personality-import"]')?.classList.contains("w-full")).toBe(true)
    expect(profile?.textContent).toContain("agentConfig.superior")
    const profileLabels = [...(profile?.querySelectorAll("label") ?? [])]
    expect(profileLabels.at(-1)?.textContent).toContain("agentConfig.superior")

    await choose(mode!, "agent")
    expect(selectText(mode!)).toBe("agentConfig.mode.agent")
    expect(work?.textContent).toContain("Goal")
    const goal = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Goal"]')!
    goal.value = "Publish the reviewed manuscript."
    goal.dispatchEvent(new Event("input", { bubbles: true }))
    for (const title of ["Edits instead of overwriting"]) {
      const label = [...document.querySelectorAll("label")].find((row) => row.textContent?.includes(title))
      label?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click()
    }
    backButton().click()
    await settle()
    expect(writes.at(-1)).toMatchObject({
      agents: {
        theron: {
          operationMode: "unattended",
          goal: "Publish the reviewed manuscript.",
          unansweredMessageNudges: false,
          colleagueMessageIntervalMinutes: 15,
          surgicalEdits: true,
        },
      },
    })
  })

  test("the Quality tab saves Strict attempts without wiping the stored levers", async () => {
    const writes: unknown[] = []
    mount({
      agents: [{ ...AGENT, config: { strict: { enabled: true, attempts: 3, verification: false } } }],
      write: (patch) => writes.push(patch),
    })
    await settle()

    const strictTab = [...document.querySelectorAll<HTMLButtonElement>("nav button")].find(
      (button) => button.textContent?.trim() === "Quality",
    )
    expect(strictTab, "the Quality tab should be offered").toBeDefined()
    strictTab!.click()
    await settle()
    expect(document.querySelector("[data-active-tab]")?.getAttribute("data-active-tab")).toBe("quality")

    const strict = document.querySelector('[data-section="strict"]')!
    expect(strict.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true)
    const attempts = strict.querySelector<HTMLInputElement>('input[aria-label="Parallel attempts"]')!
    expect(attempts.value).toBe("3")
    attempts.value = "5"
    attempts.dispatchEvent(new Event("input", { bubbles: true }))
    await settle()

    backButton().click()
    await settle()
    expect(writes.at(-1)).toMatchObject({
      agents: { theron: { strict: { enabled: true, attempts: 5, verification: false } } },
    })
  })

  test("Mind upgrades a bare-boolean Affective row to a struct without losing the stance", async () => {
    const writes: unknown[] = []
    mount({
      agents: [{ ...AGENT, config: { affective: true } }],
      write: (patch) => writes.push(patch),
    })
    await settle()

    const affectiveTab = [...document.querySelectorAll<HTMLButtonElement>("nav button")].find(
      (button) => button.textContent?.trim() === "Mind",
    )
    expect(affectiveTab, "the Mind tab should be offered").toBeDefined()
    affectiveTab!.click()
    await settle()
    expect(document.querySelector("[data-active-tab]")?.getAttribute("data-active-tab")).toBe("mind")

    const affective = document.querySelector('[data-section="affective"]')!
    expect(affective.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true)
    const temperature = affective.querySelector<HTMLInputElement>('input[aria-label="Calm temperature"]')!
    temperature.value = "0.4"
    temperature.dispatchEvent(new Event("input", { bubbles: true }))
    await settle()

    backButton().click()
    await settle()
    expect(writes.at(-1)).toMatchObject({
      agents: { theron: { affective: { enabled: true, temperature: 0.4 } } },
    })
  })


  test("Capabilities denies a tool live and adds a private recipe", async () => {
    const writes: unknown[] = []
    const removed: string[][][] = []
    mount({
      agents: [{ ...AGENT, config: { tools: { bash: false } } }],
      write: (patch) => writes.push(patch),
      remove: (paths) => removed.push(paths),
    })
    await settle()

    const toolsTab = [...document.querySelectorAll<HTMLButtonElement>("nav button")].find(
      (button) => button.textContent?.trim() === "Capabilities",
    )
    expect(toolsTab, "the Capabilities tab should be offered").toBeDefined()
    toolsTab!.click()
    await settle()

    const tools = document.querySelector('[data-section="tools"]')!
    expect(tools.textContent).toContain("bash")
    const forget = tools.querySelector<HTMLButtonElement>('[data-action="agent-tool-forget"]')!
    forget.click()
    await settle()
    expect(removed.at(-1)).toEqual([["agents", "theron", "tools"]])

    const denyRead = [...tools.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Deny read for this officer",
    )
    expect(denyRead, "a read suggestion should be offered").toBeDefined()
    denyRead!.click()
    await settle()
    expect(writes.at(-1)).toMatchObject({ agents: { theron: { tools: { read: false } } } })

    const add = tools.querySelector<HTMLButtonElement>('[data-action="agent-recipe-add"]')!
    add.click()
    await settle()
    const editor = tools.querySelector('[data-component="officer-recipe-editor"]')!
    const name = editor.querySelector<HTMLInputElement>('input[aria-label="Recipe name"]')!
    name.value = "deploy"
    name.dispatchEvent(new Event("input", { bubbles: true }))
    const description = editor.querySelector<HTMLInputElement>('input[aria-label="Recipe description"]')!
    description.value = "Ship it"
    description.dispatchEvent(new Event("input", { bubbles: true }))
    const manual = editor.querySelector<HTMLTextAreaElement>('textarea[aria-label="Recipe manual"]')!
    manual.value = "run ./ship"
    manual.dispatchEvent(new Event("input", { bubbles: true }))
    await settle()
    editor.querySelector<HTMLButtonElement>('[data-action="agent-recipe-save"]')!.click()
    await settle()
    expect(writes.at(-1)).toMatchObject({
      agents: { theron: { adhocTools: [{ name: "deploy", description: "Ship it", manual: "run ./ship" }] } },
    })
  })

  test("copy tuning adopts the prototype's model and strict, never its job", async () => {
    const writes: unknown[] = []
    mount({
      agents: [
        AGENT,
        {
          ...AGENT,
          id: "iris",
          name: "Iris",
          title: "Scout",
          config: {
            model: "spark/qwen",
            strict: { enabled: true, attempts: 3 },
            system: "Find people. Never hire without a trial.",
            name: "Iris",
          },
        },
      ],
      write: (patch) => writes.push(patch),
    })
    await settle()

    document.querySelector<HTMLDetailsElement>("details")!.open = true
    const prototype = document.querySelector<HTMLElement>('[aria-label="Prototype officer"]')
    expect(prototype, "the prototype picker should be offered").toBeDefined()
    await choose(prototype as HTMLElement, "iris")
    document.querySelector<HTMLButtonElement>('[data-action="agent-copy-tuning"]')!.click()
    await settle()
    expect(writes.at(-1)).toMatchObject({
      agents: { theron: { model: "spark/qwen", strict: { enabled: true, attempts: 3 } } },
    })
    const fragment = (writes.at(-1) as { agents: { theron: Record<string, unknown> } }).agents.theron
    expect("system" in fragment).toBe(false)
    expect("name" in fragment).toBe(false)
  })

  test("copy tuning saves pending profile edits before applying the prototype", async () => {
    const writes: unknown[] = []
    mount({
      agents: [AGENT, { ...AGENT, id: "iris", name: "Iris", config: { model: "spark/qwen" } }],
      write: (patch) => writes.push(patch),
    })
    await settle()
    const name = document.querySelector("input") as HTMLInputElement
    name.value = "Theron the Second"
    name.dispatchEvent(new Event("input", { bubbles: true }))
    await choose(document.querySelector<HTMLElement>('[aria-label="Prototype officer"]')!, "iris")
    const copy = document.querySelector<HTMLButtonElement>('[data-action="agent-copy-tuning"]')!
    expect(copy.disabled).toBe(false)
    copy.click()
    await settle()
    expect((writes[0] as { agents: { theron: { name: string } } }).agents.theron.name).toBe("Theron the Second")
    expect(writes[1]).toMatchObject({ agents: { theron: { model: "spark/qwen" } } })
  })

  test("copy tuning confirms before replacing the officer's own nudges", async () => {
    const writes: unknown[] = []
    mount({
      agents: [
        AGENT,
        {
          ...AGENT,
          id: "iris",
          name: "Iris",
          title: "Scout",
          config: {
            model: "spark/qwen",
            nudges: [
              {
                id: "n1",
                name: "Slow down",
                enabled: true,
                hook: { type: "tool-call", tool: "bash" },
                text: "Breathe.",
              },
            ],
          },
        },
      ],
      write: (patch) => writes.push(patch),
    })
    await settle()

    const prototype = document.querySelector<HTMLElement>('[aria-label="Prototype officer"]')!
    await choose(prototype as HTMLElement, "iris")
    document.querySelector<HTMLButtonElement>('[data-action="agent-copy-tuning"]')!.click()
    await settle()
    expect(writes.length).toBe(0)
    const confirmCopy = [...document.querySelectorAll("button")].filter((button) =>
      button.textContent?.includes("Copy tuning"),
    )
    confirmCopy.at(-1)!.click()
    await settle()
    expect(writes.at(-1)).toMatchObject({
      agents: { theron: { model: "spark/qwen" } },
    })
    expect(((writes.at(-1) as { agents: { theron: { nudges: unknown[] } } }).agents.theron.nudges ?? []).length).toBe(1)
  })

  test("portrait selection is a readable button with its filename separate", async () => {
    mount({ agents: [AGENT] })
    await settle()
    const input = document.querySelector<HTMLInputElement>("#agent-portrait-file")
    const label = document.querySelector<HTMLLabelElement>('label[for="agent-portrait-file"]')
    expect(input).not.toBeNull()
    expect(input!.classList.contains("sr-only")).toBe(true)
    expect(label?.textContent).toContain("agentConfig.portraitChoose")
    expect(screenText()).toContain("agentConfig.portraitNone")
    expect(screenText()).not.toContain("agentConfig.portraitRemove")
  })

  test("an uploaded portrait can be removed once, then the action disappears", async () => {
    mount({ agents: [{ ...AGENT, avatar: "/api/agent/theron/avatar?v=1" }] })
    await settle()
    const remove = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "agentConfig.portraitRemove",
    )
    expect(remove).toBeDefined()

    remove!.click()
    expect(screenText()).not.toContain("agentConfig.portraitRemove")
  })

  test("the command-caption switch belongs to Mind, not How it works", async () => {
    mount({ agents: [AGENT] })
    await settle()
    const mind = document.querySelector('[data-section="model"][data-settings-tab="mind"]')
    const work = document.querySelector('[data-section="work"][data-settings-tab="work"]')
    expect(mind?.textContent).toContain("agentConfig.toolLabels")
    expect(work?.textContent).not.toContain("agentConfig.toolLabels")
  })

  test("D2 · the model select shows the colleague's BOUND model, not Inherit", async () => {
    mount({ agents: [AGENT] })
    await settle()
    const model = document.querySelector<HTMLElement>('[aria-label="agentConfig.mind"]')!
    expect(selectText(model)).toBe("Qwen 3.8 27B")
    expect(selectText(model)).not.toBe("agentConfig.modelInherit")
  })

  test("D2 · a model arriving AFTER first paint is still selected", async () => {
    const [models, setModels] = createSignal<unknown[]>([])
    mount({ agents: [AGENT], models })
    await settle()
    const model = document.querySelector<HTMLElement>('[aria-label="agentConfig.mind"]')!
    expect(selectText(model)).toBe("agentConfig.modelInherit")

    setModels(MODELS)
    await settle()
    expect(selectText(model)).toBe("Qwen 3.8 27B")
  })

  test("🔴 a switched-off model is not offered, and the bound one is LABELLED rather than hidden", async () => {
    mount({
      agents: [AGENT],
      modelsEnabled: (key) => !(key.providerID === "spark" && key.modelID === "qwen3.8-27b"),
    })
    await settle()
    const model = document.querySelector<HTMLElement>('[aria-label="agentConfig.mind"]')!
    expect(selectText(model)).toBe("agentConfig.modelSwitchedOff")
    expect(model.textContent).not.toContain("agentConfig.modelInherit")
    expect(document.querySelector('[data-section="model"]')?.textContent).toContain("agentConfig.modelSwitchedOffHelp")

    await openSelect(model)
    const labels = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((option) => option.textContent)
    expect(labels).toContain("agentConfig.modelSwitchedOff")
    expect(labels).not.toContain("Qwen 3.8 27B")
    expect(labels).toContain("Holo 3.1")
  })

  test("a draft stays on screen while the roster is still loading", async () => {
    const writes: unknown[] = []
    mount({ agents: undefined, write: (patch) => writes.push(patch) })
    await settle()
    const name = document.querySelector("input") as HTMLInputElement | null
    if (name) {
      name.value = "Theron the Second"
      name.dispatchEvent(new Event("input", { bubbles: true }))
    }
    backButton().click()
    await settle()
    expect(document.querySelector('[data-component="agent-settings"]')).not.toBeNull()
    expect(writes).toEqual([])
  })

  for (const [action, destination] of [
    ["agent-config-back", "back"],
    ["test-home", "home"],
    ["test-officer-tab", "officer"],
  ]) {
    test(`closing through ${action} saves the draft before navigating`, async () => {
      const writes: unknown[] = []
      let finishWrite: (() => void) | undefined
      mount({
        agents: [AGENT],
        write: (patch) => {
          writes.push(patch)
          return new Promise<void>((resolve) => {
            finishWrite = resolve
          })
        },
      })
      await settle()
      const name = document.querySelector("input") as HTMLInputElement
      name.value = "Theron the Second"
      name.dispatchEvent(new Event("input", { bubbles: true }))
      document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!.click()
      await settle()
      expect(document.querySelector('[data-component="agent-settings"]')).not.toBeNull()
      expect(document.querySelector('[role="status"]')?.textContent).toContain("agentConfig.saving")
      expect(writes).toHaveLength(1)
      finishWrite!()
      await settle()
      expect(document.querySelector(`[data-page="${destination}"]`)).not.toBeNull()
      expect((writes[0] as { agents: { theron: { name: string } } }).agents.theron.name).toBe("Theron the Second")
    })
  }

  test("a failed write retains the draft and the destination can be retried", async () => {
    const writes: unknown[] = []
    let fail = true
    mount({
      agents: [AGENT],
      write: (patch) => {
        writes.push(patch)
        if (fail) throw new Error("offline")
      },
    })
    await settle()
    const name = document.querySelector("input") as HTMLInputElement
    name.value = "Theron the Second"
    name.dispatchEvent(new Event("input", { bubbles: true }))
    backButton().click()
    await settle()
    expect(document.querySelector('[data-component="agent-settings"]')).not.toBeNull()
    expect(name.value).toBe("Theron the Second")
    fail = false
    backButton().click()
    await settle()
    expect(document.querySelector('[data-page="back"]')).not.toBeNull()
    expect(writes).toHaveLength(2)
  })

  test("the latest destination wins when navigation changes during a save", async () => {
    let finishWrite: (() => void) | undefined
    let writes = 0
    mount({
      agents: [AGENT],
      write: () => {
        writes++
        return new Promise<void>((resolve) => {
          finishWrite = resolve
        })
      },
    })
    await settle()
    const name = document.querySelector("input") as HTMLInputElement
    name.value = "Theron the Second"
    name.dispatchEvent(new Event("input", { bubbles: true }))
    document.querySelector<HTMLButtonElement>('[data-action="test-home"]')!.click()
    document.querySelector<HTMLButtonElement>('[data-action="test-officer-tab"]')!.click()
    await settle()
    expect(writes).toBe(1)
    finishWrite!()
    await settle()
    expect(document.querySelector('[data-page="officer"]')).not.toBeNull()
    expect(document.querySelector('[data-page="home"]')).toBeNull()
  })

  test("an officer can set zero as a real reasoning override", async () => {
    const writes: unknown[] = []
    mount({ agents: [AGENT], write: (patch) => writes.push(patch) })
    await settle()
    const budget = document.querySelector<HTMLElement>("#agent-reasoning-budget")!
    await chooseText(budget, "0 tokens")
    expect(screenText()).toContain("agentConfig.reasoningBudgetOff")
    backButton().click()
    await settle()
    expect((writes[0] as { agents: { theron: Record<string, unknown> } }).agents.theron.reasoningBudget).toBe(0)
  })

  test("🔴 the reasoning budget is picked from presets: the default, 0, then powers of two up to 65536", async () => {
    mount({ agents: [{ ...AGENT, config: { reasoningBudget: 1000 } }] })
    await settle()
    await openSelect(document.querySelector<HTMLElement>("#agent-reasoning-budget")!)
    expect(
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((item) => item.textContent?.trim()),
    ).toEqual([
      "agentConfig.reasoningBudgetModel",
      "0 tokens",
      "64 tokens",
      "128 tokens",
      "256 tokens",
      "512 tokens",
      "1000 tokens",
      "1024 tokens",
      "2048 tokens",
      "4096 tokens",
      "8192 tokens",
      "16384 tokens",
      "32768 tokens",
      "65536 tokens",
      "agentConfig.reasoningBudgetUnlimited",
    ])
  })

  test("Unlimited is saved as its own choice, apart from the model's default", async () => {
    const writes: unknown[] = []
    mount({ agents: [AGENT], write: (patch) => writes.push(patch) })
    await settle()
    await chooseText(document.querySelector<HTMLElement>("#agent-reasoning-budget")!, "agentConfig.reasoningBudgetUnlimited")
    expect(screenText()).toContain("agentConfig.reasoningBudgetUnlimitedHelp")
    backButton().click()
    await settle()
    expect((writes[0] as { agents: { theron: Record<string, unknown> } }).agents.theron.reasoningBudget).toBe("unlimited")
  })

  test("an officer can report through another officer, while descendants cannot create a cycle", async () => {
    const writes: unknown[] = []
    const iris = { ...AGENT, id: "iris", name: "Iris", superior: "theron" }
    const wren = { ...AGENT, id: "wren", name: "Wren" }
    mount({ agents: [AGENT, iris, wren], write: (patch) => writes.push(patch) })
    await settle()
    const superior = document.querySelector<HTMLElement>("#agent-superior")!
    await openSelect(superior)
    const superiorKeys = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((option) =>
      option.getAttribute("data-key"),
    )
    expect(superiorKeys).not.toContain("iris")
    const nova = { ...AGENT, id: "nova", name: "Nova" }
    expect(superiorKeys.filter((key) => key === "nova")).toHaveLength(1)
    expect(nova.id).toBe("nova")
    const wrenOption = document.querySelector<HTMLElement>('[role="option"][data-key="wren"]')!
    wrenOption.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 }),
    )
    await Promise.resolve()
    wrenOption.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0 }),
    )
    await settle()
    backButton().click()
    await settle()
    expect((writes[0] as { agents: { theron: Record<string, unknown> } }).agents.theron.superior).toBe("wren")
  })
})

test("Work shows the three-day horizon and saves a positive whole-day override", async () => {
  const writes: unknown[] = []
  mount({ agents: [AGENT], write: (patch) => writes.push(patch) })
  await settle()
  const section = document.querySelector('[data-section="scratch-horizon"]')!
  expect(section.getAttribute("data-settings-tab")).toBe("work")
  const input = section.querySelector<HTMLInputElement>('input[type="number"]')!
  expect(input.value).toBe("3")
  expect(input.getAttribute("aria-label")).toBe("agentConfig.horizonLength")
  for (const invalid of ["0", "-1", "1.5", ""]) {
    input.value = invalid
    input.dispatchEvent(new Event("input", { bubbles: true }))
    backButton().click()
    await settle()
    expect(document.querySelector('[data-component="agent-settings"]')).not.toBeNull()
    expect(writes).toEqual([])
  }
  input.value = "7"
  input.dispatchEvent(new Event("input", { bubbles: true }))
  backButton().click()
  await settle()
  expect(document.querySelector('[data-page="back"]')).not.toBeNull()
  expect((writes[0] as { agents: { theron: Record<string, unknown> } }).agents.theron.horizonDays).toBe(7)
})

test("Work reloads the stored horizon for Nova too", async () => {
  mount({ agentID: "nova", agents: [{ ...AGENT, id: "nova", config: { horizonDays: 12 } }] })
  await settle()
  expect(document.querySelector<HTMLInputElement>('[data-section="scratch-horizon"] input[type="number"]')!.value).toBe("12")
})

test("scratch cleanup can be switched off; the days field then goes away and the choice is saved", async () => {
  const writes: unknown[] = []
  mount({ agents: [AGENT], write: (patch) => writes.push(patch) })
  await settle()
  const toggle = document.querySelector<HTMLInputElement>('[data-section="scratch-horizon"] [data-field="scratch-cleanup"] input')!
  expect(toggle.checked).toBe(true)
  toggle.checked = false
  toggle.dispatchEvent(new Event("change", { bubbles: true }))
  await settle()
  expect(document.querySelector('[data-section="scratch-horizon"] input[type="number"]')).toBeNull()
  backButton().click()
  await settle()
  expect((writes[0] as { agents: { theron: Record<string, unknown> } }).agents.theron.scratchCleanup).toBe(false)
})

test("a stored opt-out reloads as switched off", async () => {
  mount({ agents: [{ ...AGENT, config: { scratchCleanup: false } }] })
  await settle()
  expect(
    document.querySelector<HTMLInputElement>('[data-section="scratch-horizon"] [data-field="scratch-cleanup"] input')!.checked,
  ).toBe(false)
})

test("pure Chat has no scratch cleanup control", async () => {
  mount({ agents: [{ ...AGENT, kind: "chat", config: { kind: "chat" } }] })
  await settle()
  expect(document.querySelector('[data-section="scratch-horizon"]')).toBeNull()
})

test("the class a colleague may REQUIRE never offers Special", async () => {
  mount({ agents: [{ ...AGENT, config: {} }], write: () => {}, remove: () => {} })
  await settle()
  const select = document.querySelector<HTMLElement>("#agent-needs-taxonomy")!
  await openSelect(select)
  expect(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((item) => item.textContent?.trim()),
  ).toEqual(["agentConfig.needsTaxonomyNone", "taxonomy.smart", "taxonomy.usual", "taxonomy.fast"])
})

test("returning a colleague to default model and no requirement deletes both overrides", async () => {
  const writes: unknown[] = []
  const removals: string[][][] = []
  mount({
    agents: [{ ...AGENT, config: { needsTaxonomy: "smart", reasoningBudget: 512 } }],
    write: (patch) => writes.push(patch),
    remove: (paths) => removals.push(paths),
  })
  await settle()
  const model = document.querySelector<HTMLElement>('[aria-label="agentConfig.mind"]')!
  const taxonomy = document.querySelector<HTMLElement>("#agent-needs-taxonomy")!
  await choose(model, "inherit")
  await chooseText(taxonomy, "agentConfig.needsTaxonomyNone")
  await chooseText(document.querySelector<HTMLElement>("#agent-reasoning-budget")!, "agentConfig.reasoningBudgetModel")
  backButton().click()
  await settle()
  const patch = writes[0] as { agents: { theron: Record<string, unknown> } }
  expect(patch.agents.theron.model).toBeUndefined()
  expect(patch.agents.theron.needsTaxonomy).toBeUndefined()
  expect(removals).toEqual([
    [
      ["agents", "theron", "model"],
      ["agents", "theron", "needsTaxonomy"],
      ["agents", "theron", "reasoningBudget"],
    ],
  ])
})

test("Delivery offers the studio's default voice or one specific voice, grouped by where it came from", async () => {
  const originalFetch = globalThis.fetch
  const studio = {
    state: "connected",
    capabilities: { speak: { ready: true } },
    voices: [
      { id: "mine", name: "My own voice", engine: "chatter", kind: "cloned" },
      { id: "af_bella", name: "Bella", engine: "kokoro", kind: "builtin" },
      { id: "narrator", name: "Narrator", engine: "chatter", kind: "trained" },
    ],
    defaultVoice: "af_bella",
  }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (url.includes("api/novagarb/status")) return Response.json(studio)
    return new Response("{}", { status: 404 })
  }) as typeof fetch
  try {
    const writes: unknown[] = []
    mount({ agents: [AGENT], write: (patch) => writes.push(patch) })
    await settle()
    expect(document.querySelector('[data-section="voice"][data-settings-tab="profile"]')).toBeNull()
    const card = document.querySelector<HTMLElement>('[data-section="voice"][data-settings-tab="delivery"]')!
    expect(card.querySelector('[data-action="officer-voice-name"]'), "the card stays unmounted off its tab").toBeNull()

    const mindTab = [...document.querySelectorAll<HTMLButtonElement>("nav button")].find(
      (button) => button.textContent?.trim() === "Delivery",
    )
    mindTab!.click()
    await settle()
    await settle()

    const picker = card.querySelector<HTMLElement>('[data-component="select-v2"]')!
    expect(picker, "the voice picker shows without first switching read-aloud on").not.toBeNull()
    expect(selectText(picker)).toBe("officer.voice.row.name.defaultNamed")

    await openSelect(picker)
    const offered = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((item) => item.textContent?.trim())
    expect(offered).toEqual([
      "officer.voice.row.name.defaultNamed",
      "officer.voice.row.name.isDefault",
      "My own voice",
      "Narrator",
    ])
    expect(
      [...document.querySelectorAll<HTMLElement>('[data-slot="menu-v2-group-label"]')].map((label) => label.textContent),
    ).toEqual(["officer.voice.group.builtin", "officer.voice.group.cloned", "officer.voice.group.trained"])
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    await settle()

    await chooseText(picker, "Narrator")
    expect(writes.at(-1)).toEqual({ agents: { theron: { voiceName: "narrator" } } })

    dispose?.()
    host?.remove()
    document.body.innerHTML = ""
    mount({ agents: [{ ...AGENT, config: { voiceName: "narrator" } }], write: (patch) => writes.push(patch) })
    await settle()
    const deliveryAgain = [...document.querySelectorAll<HTMLButtonElement>("nav button")].find(
      (button) => button.textContent?.trim() === "Delivery",
    )
    deliveryAgain!.click()
    await settle()
    await settle()
    const saved = document.querySelector<HTMLElement>('[data-section="voice"] [data-component="select-v2"]')!
    expect(selectText(saved)).toBe("Narrator")
    await chooseText(saved, "officer.voice.row.name.defaultNamed")
    expect(writes.at(-1)).toEqual({ agents: { theron: { voiceName: "" } } })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("Mind opens with the model; viscerals have their own tab; personality lives on Profile", async () => {
  mount({ agents: [AGENT] })
  await settle()
  const mind = [...document.querySelectorAll<HTMLElement>('[data-settings-tab="mind"][data-section]')].map(
    (section) => section.dataset["section"],
  )
  expect(mind[0]).toBe("model")
  expect(mind).not.toContain("visceral-mode")
  expect(document.querySelector('[data-section="visceral-mode"]')?.getAttribute("data-settings-tab")).toBe("viscerals")
  expect(mind).not.toContain("personality")
  expect(document.querySelector('[data-section="personality"]')?.getAttribute("data-settings-tab")).toBe("profile")
})

test("Viscerals carries the Visceral mode switch, which saves its own setting", async () => {
  const writes: unknown[] = []
  mount({ agents: [AGENT], write: (patch) => writes.push(patch) })
  await settle()
  expect(document.querySelector('[data-section="visceral-mode"][data-settings-tab="viscerals"]')).not.toBeNull()
  const visceralsTab = [...document.querySelectorAll<HTMLButtonElement>("nav button")].find(
    (button) => button.textContent?.trim() === "Viscerals",
  )
  visceralsTab!.click()
  await settle()
  await settle()
  const control = document.querySelector<HTMLElement>('[data-action="officer-visceral-mode"]')
  expect(control, "Visceral mode is offered on Mind").not.toBeNull()
  const input = (control!.matches("input") ? control : control!.querySelector("input")) as HTMLInputElement | null
  ;(input ?? control!).click()
  await settle()
  expect(writes.at(-1)).toEqual({ agents: { [AGENT.id]: { visceralMode: true } } })
})

test("Feelings lets a visceral colleague feel touches in thoughts or as a feel tool, in thoughts by default", async () => {
  const writes: unknown[] = []
  mount({
    agents: [{ ...AGENT, config: { ...(AGENT as { config?: object }).config, visceralMode: true } }],
    write: (patch) => writes.push(patch),
  })
  await settle()
  const feelingsTab = [...document.querySelectorAll<HTMLButtonElement>("nav button")].find(
    (button) => button.textContent?.trim() === "Feelings",
  )
  feelingsTab!.click()
  await settle()
  await settle()
  const arrival = document.querySelector<HTMLElement>('[data-action="officer-touch-arrival"]')
  expect(arrival, "Touches arrive is offered once Visceral mode is on").not.toBeNull()
  expect(selectText(arrival!)).toBe("officer.viscerals.arrival.thought")
  await chooseText(arrival!, "officer.viscerals.arrival.tool")
  expect(writes.at(-1)).toEqual({ agents: { [AGENT.id]: { touchArrival: "tool" } } })
})

test("Viscerals saves a visceral colleague's world actions as clean verbs", async () => {
  const writes: unknown[] = []
  mount({
    agents: [{ ...AGENT, config: { ...(AGENT as { config?: object }).config, visceralMode: true } }],
    write: (patch) => writes.push(patch),
  })
  await settle()
  const visceralsTab = [...document.querySelectorAll<HTMLButtonElement>("nav button")].find(
    (button) => button.textContent?.trim() === "Viscerals",
  )
  visceralsTab!.click()
  await settle()
  await settle()
  const field = document.querySelector<HTMLElement>('[data-action="officer-world-actions"]')
  expect(field, "World actions is offered once Visceral mode is on").not.toBeNull()
  const input = (field!.matches("input") ? field : field!.querySelector("input")) as HTMLInputElement
  input.value = "Cover, steer steer, two-words"
  input.dispatchEvent(new Event("change", { bubbles: true }))
  await settle()
  expect(writes.at(-1)).toEqual({ agents: { [AGENT.id]: { worldActions: ["cover", "steer"] } } })
})

test("Diary keeps a visceral colleague's diary on by default, shows how many pages it holds, erases them only once confirmed, and saves switching it off", async () => {
  const writes: unknown[] = []
  const asked: { url: string; method: string }[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const method = (input instanceof Request ? input.method : init?.method) ?? "GET"
    asked.push({ url, method })
    const located = (data: unknown) =>
      new Response(JSON.stringify({ location: { directory: "C:\\work", root: "C:\\work", origin: "test" }, data }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    if (url.includes("/diary") && method === "DELETE") return located({ erased: 2 })
    return url.includes("/diary")
      ? located({ format: "novaclaw.diary/1", pages: [{ day: "2026-11-21", text: "a" }, { day: "2026-11-22", text: "b" }] })
      : new Response("{}", { status: 404 })
  }) as unknown as typeof fetch
  try {
    mount({
      agents: [{ ...AGENT, config: { ...(AGENT as { config?: object }).config, visceralMode: true } }],
      write: (patch) => writes.push(patch),
    })
    await settle()
    const diaryTab = [...document.querySelectorAll<HTMLButtonElement>("nav button")].find(
      (button) => button.textContent?.trim() === "Diary",
    )
    diaryTab!.click()
    await settle()
    await settle()
    await settle()
    const control = document.querySelector<HTMLElement>('[data-action="officer-visceral-diary"]')
    expect(control, "the diary has its own tab").not.toBeNull()
    const input = (control!.matches("input") ? control : control!.querySelector("input")) as HTMLInputElement | null
    expect(input?.checked ?? control!.getAttribute("aria-checked") === "true", "the diary starts on").toBe(true)
    for (let tries = 0; tries < 40 && !asked.some((call) => call.url.includes("/diary")); tries++) await settle()
    await settle()
    expect(document.querySelector('[data-action="officer-diary-export"]')).not.toBeNull()
    expect(asked.some((call) => call.url.includes(`/api/agent/${AGENT.id}/diary`))).toBe(true)
    expect(document.querySelector('[data-slot="officer-diary-count"]')).not.toBeNull()
    expect(document.querySelector<HTMLButtonElement>('[data-action="officer-diary-erase"]')?.disabled, "erase is open once pages are held").toBe(false)
    expect(document.querySelector('[data-action="officer-compaction-diary"]'), "lines per compaction is retired").toBeNull()
    const inputOf = (action: string) => {
      const found = document.querySelector<HTMLElement>(`[data-action="${action}"]`)
      return (found!.matches("input") ? found : found!.querySelector("input")) as HTMLInputElement
    }
    expect([inputOf("officer-diary-keywords-min").value, inputOf("officer-diary-keywords-max").value]).toEqual(["2", "5"])
    inputOf("officer-diary-keywords-max").value = "8"
    inputOf("officer-diary-keywords-max").dispatchEvent(new Event("change", { bubbles: true }))
    await settle()
    expect(writes.at(-1)).toEqual({ agents: { [AGENT.id]: { diaryKeywordsMin: 2, diaryKeywordsMax: 8 } } })
    inputOf("officer-diary-keywords-min").value = "10"
    inputOf("officer-diary-keywords-min").dispatchEvent(new Event("change", { bubbles: true }))
    await settle()
    expect(writes.at(-1), "a minimum above the maximum lifts the maximum with it").toEqual({
      agents: { [AGENT.id]: { diaryKeywordsMin: 10, diaryKeywordsMax: 10 } },
    })
    document.querySelector<HTMLElement>('[data-action="officer-diary-erase"]')!.click()
    await settle()
    expect(asked.some((call) => call.method === "DELETE"), "nothing is erased before the user confirms").toBe(false)
    const confirmButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "officer.diary.erase" && button.dataset["action"] !== "officer-diary-erase",
    )
    expect(confirmButton, "erasing asks first").not.toBeUndefined()
    confirmButton!.click()
    for (let tries = 0; tries < 40 && !asked.some((call) => call.method === "DELETE"); tries++) await settle()
    expect(asked.some((call) => call.method === "DELETE" && call.url.includes(`/api/agent/${AGENT.id}/diary`))).toBe(true)
    ;(input ?? control!).click()
    await settle()
    expect(writes.at(-1)).toEqual({ agents: { [AGENT.id]: { visceralDiary: false } } })
  } finally {
    globalThis.fetch = realFetch
  }
})

test("Delivery carries the visual, emoji and touch switches, each off its tab until opened and each saving its own setting", async () => {
  const writes: unknown[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch
  try {
  mount({ agents: [AGENT], write: (patch) => writes.push(patch) })
  await settle()
  const sections = ["visual-delivery", "emoji-delivery", "touch-delivery"].map(
    (name) => document.querySelector<HTMLElement>(`[data-section="${name}"][data-settings-tab="delivery"]`)!,
  )
  for (const section of sections) expect(section, "every Delivery card has its section").not.toBeNull()
  expect(document.querySelector('[data-action="officer-touch-delivery"]'), "unmounted off its tab").toBeNull()

  const deliveryTab = [...document.querySelectorAll<HTMLButtonElement>("nav button")].find(
    (button) => button.textContent?.trim() === "Delivery",
  )
  deliveryTab!.click()
  await settle()
  await settle()

  const saved: Record<string, string> = {
    "officer-visual-delivery": "visualDelivery",
    "officer-emoji-reactions": "emojiReactions",
    "officer-touch-delivery": "touchDelivery",
  }
  for (const [action, setting] of Object.entries(saved)) {
    const control = document.querySelector<HTMLElement>(`[data-action="${action}"]`)
    expect(control, `${action} is offered on Delivery`).not.toBeNull()
    const input = (control!.matches("input") ? control : control!.querySelector("input")) as HTMLInputElement | null
    expect(input?.checked ?? control!.getAttribute("aria-checked") === "true", `${setting} starts off`).toBe(false)
    ;(input ?? control!).click()
    await settle()
    expect(writes.at(-1)).toEqual({ agents: { [AGENT.id]: { [setting]: true } } })
  }
  } finally {
    globalThis.fetch = realFetch
  }
})

const openTab = async (label: string) => {
  const tab = [...document.querySelectorAll<HTMLButtonElement>("nav button")].find((button) => button.textContent?.trim() === label)
  expect(tab, `the ${label} tab should be offered`).toBeDefined()
  tab!.click()
  await settle()
  await settle()
}

const switchInput = (action: string) => {
  const field = document.querySelector<HTMLElement>(`[data-action="${action}"]`)
  expect(field, `${action} should be offered`).not.toBeNull()
  return (field!.matches("input") ? field : field!.querySelector("input")) as HTMLInputElement
}

const flip = async (action: string, checked: boolean) => {
  const input = switchInput(action)
  input.checked = checked
  input.dispatchEvent(new Event("change", { bubbles: true }))
  await settle()
}

test("Feelings offers Perplexity and Self assess switched off, and saves each with its threshold", async () => {
  const writes: unknown[] = []
  mount({ agents: [AGENT], write: (patch) => writes.push(patch) })
  await settle()
  await openTab("Feelings")
  expect(switchInput("officer-perplexity").checked).toBe(false)
  expect(switchInput("officer-perplexity-self-assess").checked).toBe(false)
  expect(document.querySelector('[data-action="officer-perplexity-threshold"]'), "the threshold waits for Perplexity").toBeNull()
  await flip("officer-perplexity", true)
  expect(writes.at(-1)).toEqual({ agents: { [AGENT.id]: { perplexity: true } } })
  await flip("officer-perplexity-self-assess", true)
  expect(writes.at(-1)).toEqual({ agents: { [AGENT.id]: { perplexitySelfAssess: true } } })
})

test("a colleague with Perplexity on shows its threshold, saves a new one and refuses a nonsense one", async () => {
  const writes: unknown[] = []
  mount({ agents: [{ ...AGENT, config: { ...(AGENT as { config?: object }).config, perplexity: true } }], write: (patch) => writes.push(patch) })
  await settle()
  await openTab("Feelings")
  expect(switchInput("officer-perplexity").checked).toBe(true)
  const threshold = document.querySelector<HTMLInputElement>('[data-action="officer-perplexity-threshold"]')!
  expect(threshold.value).toBe("3")
  threshold.value = "6.5"
  threshold.dispatchEvent(new Event("change", { bubbles: true }))
  await settle()
  expect(writes.at(-1)).toEqual({ agents: { [AGENT.id]: { perplexityThreshold: 6.5 } } })
  const written = writes.length
  threshold.value = "0"
  threshold.dispatchEvent(new Event("change", { bubbles: true }))
  await settle()
  expect(writes.length).toBe(written)
  expect(threshold.value).toBe("3")
})

test("Genome offers Statistics switched off and saves switching it on", async () => {
  const writes: unknown[] = []
  mount({ agents: [AGENT], write: (patch) => writes.push(patch) })
  await settle()
  await openTab("Genome")
  expect(switchInput("officer-gene-statistics").checked).toBe(false)
  await flip("officer-gene-statistics", true)
  expect(writes.at(-1)).toEqual({ agents: { [AGENT.id]: { geneStatistics: true } } })
})
