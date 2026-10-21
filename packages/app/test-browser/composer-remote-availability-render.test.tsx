import { afterEach, describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { render } from "solid-js/web"
import { LanguageContext } from "@/context/language"
import { dict as en } from "@/i18n/en"
import {
  RemoteChatSection,
  type ComposerRemoteChatChoice,
  type ComposerRemoteChatState,
} from "@/components/composer/features-control"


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

const ACCOUNTS = [
  { id: "a1", label: "Nancy Telegram", driverName: "Telegram", state: "connected" },
  { id: "a2", label: "Studio Discord", driverName: "Discord", state: "connected" },
]

function state(over: Partial<ComposerRemoteChatState>): ComposerRemoteChatState {
  return {
    availability: "ready",
    bindable: true,
    accounts: [],
    binding: undefined,
    loadChats: async () => ({ ok: true, chats: [] as ComposerRemoteChatChoice[] }),
    connect: async () => "ok" as const,
    disconnect: async () => undefined,
    openSettings: () => undefined,
    ...over,
  }
}

let dispose: (() => void) | undefined
let host: HTMLDivElement | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ""
})

function mount(initial: ComposerRemoteChatState) {
  const [remote, setRemote] = createSignal(initial)
  host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(
    () => (
      <LanguageContext.Provider value={LANGUAGE as never}>
        <RemoteChatSection remote={remote()} />
      </LanguageContext.Provider>
    ),
    host,
  )
  return setRemote
}

const text = () => document.querySelector('[data-section="remote-chat"]')?.textContent ?? ""
const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`)
const action = (name: string) => document.querySelector(`[data-action="${name}"]`)

describe("the remote-chat section says WHICH of the three things happened", () => {
  test("a FAILED read names the outage and never claims the account list is empty", () => {
    mount(state({ availability: "failed", accounts: [] }))

    expect(slot("remote-unavailable")).not.toBeNull()
    expect(text()).toContain(en["prompt.remote.unavailable"])
    expect(text()).not.toContain(en["prompt.remote.none"])
    expect(action("remote-open-settings")).toBeNull()
  })

  test("a failed read with accounts already in hand is still the outage, not a picker", () => {
    mount(state({ availability: "failed", accounts: ACCOUNTS }))

    expect(slot("remote-unavailable")).not.toBeNull()
    expect(action("remote-link")).toBeNull()
  })

  test("CONTROL — a SUCCESSFUL read with no accounts still says exactly what it always said", () => {
    mount(state({ availability: "ready", accounts: [] }))

    expect(action("remote-open-settings")).not.toBeNull()
    expect(text()).toContain(en["prompt.remote.none"])
    expect(slot("remote-unavailable")).toBeNull()
    expect(slot("remote-checking")).toBeNull()
  })

  test("CONTROL — a successful read WITH accounts reaches the picker, unchanged", () => {
    mount(state({ availability: "ready", accounts: ACCOUNTS }))

    expect(action("remote-link")).not.toBeNull()
    expect(text()).toContain(en["prompt.remote.link"])
    expect(slot("remote-unavailable")).toBeNull()
  })

  test("a read still IN FLIGHT over an empty list says so, and does not blank a live picker", () => {
    const setRemote = mount(state({ availability: "loading", accounts: [] }))
    expect(slot("remote-checking")).not.toBeNull()
    expect(text()).not.toContain(en["prompt.remote.none"])

    setRemote(state({ availability: "loading", accounts: ACCOUNTS }))
    expect(slot("remote-checking")).toBeNull()
    expect(action("remote-link")).not.toBeNull()
  })

  test("a draft (no session yet) is unchanged by any of this", () => {
    mount(state({ availability: "failed", bindable: false }))
    expect(text()).toContain(en["prompt.remote.draft"])
    expect(slot("remote-unavailable")).toBeNull()
  })
})
