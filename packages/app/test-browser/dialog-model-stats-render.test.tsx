import { testPlatform } from "./lib/test-platform"
import { afterEach, expect, test } from "bun:test"
import { onMount } from "solid-js"
import { render } from "solid-js/web"
import { DialogProvider, useDialog } from "@novaclaw/ui/context/dialog"
import { LanguageContext } from "@/context/language"
import { PlatformProvider } from "@/context/platform"
import { SettingsProvider } from "@/context/settings"
import { DialogModelStats } from "@/components/settings-v2/dialog-model-stats"
import type { UsageSummary } from "@/utils/usage-api"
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

const USAGE: UsageSummary = {
  totalSessions: 1,
  totalMessages: 3,
  totalCost: 0,
  totalTokens: { input: 12_345, output: 678, reasoning: 90, cache: { read: 111_000, write: 0 } },
  toolUsage: {},
  modelUsage: {
    "local/alpha": {
      messages: 3,
      cost: 0,
      tokens: { input: 12_345, output: 678, reasoning: 90, cache: { read: 111_000, write: 0 } },
      typical: {},
      prefixCache: { observations: 0, expectedCachedTokens: 0, matchedPrefixBytes: 0, promptBytes: 0 },
    },
  },
  dateRange: { earliest: 0, latest: 0 },
  days: 0,
  costPerDay: 0,
  tokensPerSession: 0,
  medianTokensPerSession: 0,
}

const Opener = () => {
  const dialog = useDialog()
  onMount(() => {
    dialog.push(() => (
      <DialogModelStats
        http={{ url: "http://localhost:4096" } as never}
        modelRef="local/alpha"
        modelName="Alpha"
      />
    ))
  })
  return null
}

function mount() {
  const original = globalThis.fetch
  ;(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : ((input as Request).url ?? String(input))
    if (url.includes("api/usage")) return json(USAGE)
    return json({})
  }) as typeof fetch
  restoreFetch = () => {
    ;(globalThis as { fetch: typeof fetch }).fetch = original
  }

  const host = document.createElement("div")
  document.body.append(host)
  dispose = render(
    () => (
      <PlatformProvider value={testPlatform()}>
        <SettingsProvider>
          <LanguageContext.Provider value={languageStub as never}>
            <DialogProvider>
              <Opener />
            </DialogProvider>
          </LanguageContext.Provider>
        </SettingsProvider>
      </PlatformProvider>
    ),
    host,
  )
}

const settle = async (times = 32) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const rowValue = (title: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-component="settings-v2-row"]')]
    .find((row) => row.querySelector('[data-slot="settings-v2-row-title"]')?.firstChild?.textContent?.trim() === title)
    ?.querySelector<HTMLElement>('[data-slot="settings-v2-row-control"]')?.textContent?.trim()

test("the model statistics show input tokens, and they are the FRESH input", async () => {
  mount()
  await settle()

  const text = document.body.textContent ?? ""
  expect(text).toContain(en["settings.models.stats.title"].replace("{{model}}", "Alpha"))
  expect(rowValue(en["settings.models.stats.input"])).toBe((12_345).toLocaleString())
  expect(rowValue(en["settings.models.stats.generated"])).toBe((678).toLocaleString())
})
