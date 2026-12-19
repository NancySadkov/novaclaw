import { afterEach, describe, expect, test, mock } from "bun:test"
import type { SessionMessage } from "@novaclaw/sdk/v2"
import { MarkedContext } from "@novaclaw/ui/context/marked"
import { I18nProvider, type UiI18n } from "@novaclaw/ui/context/i18n"
import { dict as uiEn } from "@novaclaw/ui/i18n/en"
import { sessionErrorEnglish, type SessionErrorKey } from "@novaclaw/core/session/session-error"
import { render } from "solid-js/web"

mock.module("../../session-ui/src/components/markdown-shiki.worker.ts?worker&url", () => ({ default: "worker.js" }))
const { NativeTranscript } = await import("@novaclaw/session-ui/v2/native-transcript")

const fill = (template: string, params?: Record<string, unknown>) =>
  params === undefined
    ? template
    : template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, name: string) => String(params[name.trim()] ?? ""))
const en: UiI18n = {
  locale: () => "en",
  t: (key, params) =>
    key.startsWith("session.error.")
      ? sessionErrorEnglish(key as SessionErrorKey, params as never)
      : fill((uiEn as Record<string, string>)[key] ?? "", params),
  plural: (group, count) => fill((uiEn as Record<string, string>)[`${group}.other`] ?? "", { count }),
}

let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  document.body.innerHTML = ""
})

const prompt: SessionMessage = { id: "u1", type: "user", text: "hiiii", time: { created: 0 } } as SessionMessage

const felt: SessionMessage = {
  id: "msg_felt_1",
  type: "synthetic",
  text: "Oh... I feel Nancy just kissed me on the lips gently...",
  time: { created: 1 },
} as SessionMessage

function mount(messages: SessionMessage[]) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(
    () => (
      <I18nProvider value={en}>
        <MarkedContext.Provider
          value={{ parser: { parse: async (text: string) => text }, resolveFile: () => undefined } as never}
        >
          <NativeTranscript messages={messages} status={{ type: "idle" } as never} />
        </MarkedContext.Provider>
      </I18nProvider>
    ),
    host,
  )
  return host
}

describe("a felt touch in the transcript", () => {
  test("shows as a Feel tool row, never as a message card", () => {
    const host = mount([prompt, felt])
    const row = host.querySelector('[data-slot="native-felt"]')
    expect(row, "the touch renders as a tool row").not.toBeNull()
    expect(row!.textContent).toContain("Feel")
    expect(row!.textContent).toContain("Oh... I feel Nancy just kissed me on the lips gently...")
    expect(host.querySelector('[data-slot="native-notice-visible"]')).toBeNull()
  })

  test("a touch felt mid-thought shows as a Feel row inside the thinking, between its two halves", () => {
    const thinking = {
      id: "msg_a1",
      type: "assistant",
      agent: "elara",
      model: { providerID: "test", id: "test" },
      content: [
        { type: "reasoning", id: "reasoning-0", text: "Nancy says hi, I \n", time: { created: 1, completed: 2 } },
        { type: "reasoning", id: "felt-0", text: "*Nancy just hugged you gently...*", time: { created: 2, completed: 2 } },
        { type: "reasoning", id: "reasoning-1", text: "aww, she hugged me.", time: { created: 2, completed: 3 } },
        { type: "text", id: "text-0", text: "Hugging you back!" },
      ],
      time: { created: 1, completed: 3 },
    } as unknown as SessionMessage
    const host = mount([prompt, thinking])
    const row = host.querySelector('[data-slot="native-felt"]')
    expect(row, "the mid-thought touch renders as a Feel row").not.toBeNull()
    expect(row!.textContent).toContain("Nancy just hugged you gently...")
    expect(row!.textContent).not.toContain("*")
    expect(host.querySelectorAll('[data-slot="native-reasoning"]').length).toBe(2)
  })

  test("a touch the colleague gives while thinking has its own row in the work log, naming the touch and how", () => {
    const touching = {
      id: "msg_a2",
      type: "assistant",
      agent: "elara",
      model: { providerID: "test", id: "test" },
      content: [
        { type: "reasoning", id: "reasoning-0", text: "Closer now. ~touch sensually nuzzle_neck~ Completed.\n", time: { created: 1, completed: 2 } },
        { type: "reasoning", id: "visceral-thought-0", text: "~touch sensually nuzzle_neck~ Completed.", time: { created: 2, completed: 2 } },
        { type: "text", id: "text-0", text: "Mm." },
      ],
      time: { created: 1, completed: 3 },
    } as unknown as SessionMessage
    const host = mount([prompt, touching])
    const rows = [...host.querySelectorAll('[data-slot="native-visceral"]')]
    expect(rows.map((row) => row.getAttribute("data-visceral"))).toEqual(["touch"])
    expect(rows[0]!.textContent).toContain("Touch")
    expect(rows[0]!.textContent).toContain("Nuzzle neck · sensually")
    expect(host.querySelectorAll('[data-slot="native-reasoning"]').length).toBe(1)
  })
})
