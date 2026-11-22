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

const ENDPOINT = "http://192.168.178.40:8010/v1/chat/completions"

const fault = (id: string, createdAt: number, target = ENDPOINT): SessionMessage =>
  ({
    id,
    type: "assistant",
    agent: "iris",
    model: { providerID: "test", id: "test" },
    content: [],
    finish: "error",
    error: { type: "unknown", message: `HTTP transport failed (target ${target})`, _tag: "Transport", retryable: true },
    time: { created: createdAt, completed: createdAt + 1_000 },
  }) as unknown as SessionMessage

const prompt: SessionMessage = { id: "u1", type: "user", text: "Keep going", time: { created: 0 } } as SessionMessage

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

describe("a repeated provider outage folds to one row", () => {
  test("three identical faults render one fold with the count and the outage", () => {
    const host = mount([prompt, fault("a1", 1_000), fault("a2", 2_000), fault("a3", 3_000)])
    const folds = host.querySelectorAll('[data-slot="native-fault-fold"]')
    expect(folds.length).toBe(1)
    const fold = folds[0]!
    expect(fold.querySelector('[data-slot="native-fault-fold-headline"]')?.textContent).toContain("192.168.178.40:8010")
    expect(fold.querySelector('[data-slot="native-fault-fold-count"]')?.textContent).toBe("3 failed attempts")
    expect(fold.querySelector('[data-slot="native-fault-fold-outage"]')?.textContent).toBe("3.0s outage")
    expect(fold.querySelectorAll('[data-slot="native-fault-attempts"] > li').length).toBe(3)
    expect(fold.querySelectorAll('[data-slot="native-error"]').length).toBe(1)
  })

  test("a lone fault keeps the single card it has always had", () => {
    const host = mount([prompt, fault("a1", 1_000)])
    expect(host.querySelectorAll('[data-slot="native-fault-fold"]').length).toBe(0)
    expect(host.querySelectorAll('[data-slot="native-error"]').length).toBe(1)
  })

  test("an outage folds its failover chain into one row, naming the model per attempt", () => {
    const host = mount([prompt, fault("a1", 1_000), fault("a2", 2_000, "http://127.0.0.1:1/v1/chat/completions")])
    const fold = host.querySelector('[data-slot="native-fault-fold"]')!
    expect(fold).not.toBeNull()
    expect(fold.querySelector('[data-slot="native-fault-fold-count"]')?.textContent).toBe("2 failed attempts")
    expect(fold.querySelectorAll('[data-slot="native-fault-attempts"] > li').length).toBe(2)
    expect(host.querySelectorAll('[data-slot="native-error"]').length).toBe(1)
  })
})
