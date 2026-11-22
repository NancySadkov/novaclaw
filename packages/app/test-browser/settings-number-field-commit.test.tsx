import { testPlatform } from "./lib/test-platform"
import { afterEach, describe, expect, test } from "bun:test"
import { createSignal, type JSX } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { createConfigRemover } from "@/utils/config-remove"
import { render } from "solid-js/web"
import { LanguageContext } from "@/context/language"
import { PlatformProvider } from "@/context/platform"
import { ServerSyncContext } from "@/context/server-sync"
import { SettingsProvider } from "@/context/settings"
import { OfficerContext } from "@/components/settings-v2/officer-context"
import { SettingsNumberFieldV2 } from "@/components/settings-v2/parts/number-field"
import { dict as en } from "@/i18n/en"
import { languageStub } from "./language-stub"


let dispose: (() => void) | undefined
let host: HTMLDivElement | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ""
})

function mount(panel: (officer: () => Record<string, unknown>) => JSX.Element, initial: Record<string, unknown>) {
  const counts = { patch: 0, remove: 0 }
  const [store, setStore] = createStore<{ config: Record<string, unknown>; path: unknown }>({
    config: initial,
    path: { directory: "/tmp/tunes", home: "/home/tester" },
  })

  const sync = () => ({
    data: store,
    updateConfig: async (patch: Record<string, unknown>) => {
      counts.patch++
      const merge = (before: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> => {
        const result = { ...before }
        for (const [key, value] of Object.entries(next)) {
          if (value === undefined) continue
          result[key] =
            value && typeof value === "object" && !Array.isArray(value)
              ? merge((result[key] ?? {}) as Record<string, unknown>, value as Record<string, unknown>)
              : value
        }
        return result
      }
      setStore("config", reconcile(merge(store.config, patch)))
      return {}
    },
    removeConfig: createConfigRemover({
      current: () => store.config,
      remove: async (paths) => {
        counts.remove++
        const next = JSON.parse(JSON.stringify(store.config))
        for (const path of paths) {
          let parent = next
          for (const key of path.slice(0, -1)) parent = parent[key]
          delete parent[path.at(-1)!]
        }
        setStore("config", reconcile(next))
      },
      refresh: async () => {},
    }),
    refetchConfig: async () => {
      setStore("config", (prev) => ({ ...prev }))
      return {}
    },
  })

  host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(
    () => (
      <PlatformProvider value={testPlatform()}>
        <SettingsProvider>
          <LanguageContext.Provider value={languageStub as never}>
            <ServerSyncContext.Provider value={sync as never}>{panel(() => ((store.config.agents as Record<string, Record<string, unknown>>)?.nova ?? {}))}</ServerSyncContext.Provider>
          </LanguageContext.Provider>
        </SettingsProvider>
      </PlatformProvider>
    ),
    host,
  )
  return { counts, config: () => store.config }
}

const settle = async (times = 8) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const box = (label: string) => {
  const found = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement | null
  if (!found) throw new Error(`no number box labelled "${label}"`)
  return found
}

const typeInto = (input: HTMLInputElement, value: string) => {
  for (let i = 1; i <= value.length; i++) {
    input.value = value.slice(0, i)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }
}

const commit = (input: HTMLInputElement, value: string) => {
  input.value = value
  input.dispatchEvent(new Event("change", { bubbles: true }))
}

const refusals = () => [...document.querySelectorAll('[data-slot="settings-v2-number-refused"]')]

const CADENCE = en["officer.context.todo.cadence.title"]
const BUDGET = en["officer.context.todo.budget.title"]

describe("Context — a value below the field's minimum can be typed", () => {
  test("typing 512 into a min-64 box writes nothing until it is committed, then writes 512 once", async () => {
    const { counts, config } = mount((officer) => <OfficerContext agentID="nova" config={officer} />, { agents: { nova: { context: {} } } })
    await settle()

    typeInto(box(BUDGET), "512")
    await settle()
    expect(counts.patch).toBe(0)
    expect(box(BUDGET).value).toBe("512")

    commit(box(BUDGET), "512")
    await settle()

    expect(counts.patch).toBe(1)
    expect(((config().agents as { nova: { context: Record<string, unknown> } }).nova.context as { todo_reminder?: { max_tokens?: number } }).todo_reminder?.max_tokens).toBe(512)
    expect(box(BUDGET).value).toBe("512")
    expect(refusals()).toHaveLength(0)
  })

  test("the control: an ordinary in-range edit still persists, and three edits are three writes", async () => {
    const { counts, config } = mount((officer) => <OfficerContext agentID="nova" config={officer} />, { agents: { nova: { context: {} } } })
    await settle()

    commit(box(CADENCE), "12")
    await settle()
    expect(counts.patch).toBe(1)

    commit(box(CADENCE), "20")
    await settle()
    commit(box(CADENCE), "3")
    await settle()

    expect(counts.patch).toBe(3)
    expect(((config().agents as { nova: { context: Record<string, unknown> } }).nova.context as { todo_reminder?: { cadence?: number } }).todo_reminder?.cadence).toBe(3)
  })

  test("an out-of-range value is refused BY NAME and never stored", async () => {
    const { counts, config } = mount((officer) => <OfficerContext agentID="nova" config={officer} />, { agents: { nova: { context: {} } } })
    await settle()

    commit(box(BUDGET), "5000")
    await settle()

    expect(counts.patch).toBe(0)
    expect((config().agents as { nova: { context: Record<string, unknown> } }).nova.context).toEqual({})
    const said = refusals()
    expect(said).toHaveLength(1)
    expect(said[0]!.textContent).toBe("Enter a whole number between 64 and 4096")
    expect(box(BUDGET).value).toBe("5000")
  })

  test("returning to the field clears the refusal, and the correction then persists", async () => {
    const { counts, config } = mount((officer) => <OfficerContext agentID="nova" config={officer} />, { agents: { nova: { context: {} } } })
    await settle()

    commit(box(BUDGET), "5000")
    await settle()
    expect(refusals()).toHaveLength(1)

    box(BUDGET).dispatchEvent(new FocusEvent("focus", { bubbles: false }))
    await settle()
    expect(refusals()).toHaveLength(0)

    commit(box(BUDGET), "512")
    await settle()
    expect(counts.patch).toBe(1)
    expect(((config().agents as { nova: { context: Record<string, unknown> } }).nova.context as { todo_reminder?: { max_tokens?: number } }).todo_reminder?.max_tokens).toBe(512)
  })
})

describe("a human-unit duration may explicitly accept fractions", () => {
  test("0.5 commits and empty clears through the same door", async () => {
    const commits: number[] = []
    let clears = 0
    const [value, setValue] = createSignal<number | undefined>()
    mount(
      () => (
        <SettingsNumberFieldV2
          value={value}
          min={0.5}
          max={60}
          step={0.5}
          allowDecimal
          ariaLabel="Timeout"
          onCommit={(next) => {
            commits.push(next)
            setValue(next)
          }}
          onClear={() => {
            clears += 1
            setValue(undefined)
          }}
        />
      ),
      {},
    )

    commit(box("Timeout"), "0.5")
    await settle()
    expect(commits).toEqual([0.5])

    commit(box("Timeout"), "")
    await settle()
    expect(clears).toBe(1)
    expect(refusals()).toHaveLength(0)
  })
})

describe("Context tab — the guard card and its splits", () => {
  test("shows two three-part bars and the shipped threshold", async () => {
    mount((officer) => <OfficerContext agentID="nova" config={officer} />, { agents: { nova: { context: {} } } })
    await settle()

    expect(document.querySelector('[data-section="context-guard"]')?.textContent).toContain(
      en["officer.context.guard.enabled.title"],
    )

    const profiles = [...document.querySelectorAll<HTMLElement>("[data-context-profile]")]
    expect(profiles.map((profile) => profile.dataset.contextProfile)).toEqual([
      "officer",
      "sub-agent",
    ])
    for (const profile of profiles) {
      expect(profile.querySelectorAll(".settings-v2-allocation-seg")).toHaveLength(3)
      expect(profile.querySelectorAll(".settings-v2-allocation-handle")).toHaveLength(2)
    }

    expect(box(en["officer.context.compaction.threshold.title"]).value).toBe("100")
  })

  test("an arrow key transfers one point between neighbours and commits once", async () => {
    const { counts, config } = mount((officer) => <OfficerContext agentID="nova" config={officer} />, { agents: { nova: { context: {} } } })
    await settle()

    const handle = document.querySelector<HTMLButtonElement>(
      '[data-context-profile="officer"] .settings-v2-allocation-handle',
    )
    expect(handle).not.toBeNull()
    handle!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    await settle()

    expect(counts.patch).toBe(1)
    expect((config().agents as { nova: { context: Record<string, unknown> } }).nova.context).toMatchObject({
      profiles: { officer: { system: 30, messages: 46, tool_output: 24 } },
    })
  })

  test("the compaction threshold commits through the shared number field", async () => {
    const { counts, config } = mount((officer) => <OfficerContext agentID="nova" config={officer} />, { agents: { nova: { context: {} } } })
    await settle()

    commit(box(en["officer.context.compaction.threshold.title"]), "70")
    await settle()

    expect(counts.patch).toBe(1)
    expect((config().agents as { nova: { compaction: Record<string, unknown> } }).nova.compaction).toMatchObject({ threshold: 70 })
  })
})
