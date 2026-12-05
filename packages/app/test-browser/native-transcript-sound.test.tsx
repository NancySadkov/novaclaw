import { afterEach, describe, expect, test, mock } from "bun:test"
import type { SessionMessage } from "@novaclaw/sdk/v2"
import { MarkedContext } from "@novaclaw/ui/context/marked"
import { I18nProvider, type UiI18n } from "@novaclaw/ui/context/i18n"
import { dict as uiEn } from "@novaclaw/ui/i18n/en"
import { render } from "solid-js/web"
import { PLAYER_CLASS, agentFileResolver } from "@/apps/agent-file-link"
import { setInstanceFileReader } from "@/apps/instance-origin"

mock.module("../../session-ui/src/components/markdown-shiki.worker.ts?worker&url", () => ({ default: "worker.js" }))
const { NativeTranscript } = await import("@novaclaw/session-ui/v2/native-transcript")

const en: UiI18n = {
  locale: () => "en",
  t: (key) => (uiEn as Record<string, string>)[key] ?? "",
  plural: (group) => (uiEn as Record<string, string>)[`${group}.other`] ?? "",
}

let dispose: (() => void) | undefined
const reads: string[] = []

afterEach(() => {
  dispose?.()
  dispose = undefined
  reads.length = 0
  setInstanceFileReader(undefined)
  document.body.innerHTML = ""
})

const prompt = { id: "u1", type: "user", text: "wake me", time: { created: 0 } } as SessionMessage
const answer = (sounds?: readonly { path: string; name: string }[]) =>
  ({
    id: "msg_a1",
    type: "assistant",
    agent: "elara",
    model: { providerID: "spark", id: "qwen" },
    content: [{ type: "text", id: "t1", text: "07:30. Up." }],
    ...(sounds === undefined ? {} : { sounds }),
    time: { created: 1, completed: 2 },
  }) as unknown as SessionMessage

function mount(messages: SessionMessage[]) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(
    () => (
      <I18nProvider value={en}>
        <MarkedContext.Provider value={{ parser: { parse: async (text: string) => text }, resolveFile: () => agentFileResolver } as never}>
          <NativeTranscript messages={messages} status={{ type: "idle" } as never} />
        </MarkedContext.Provider>
      </I18nProvider>
    ),
    host,
  )
  return host
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

describe("a sound in the transcript", () => {
  test("shows under the turn with its name, a silent player and Save", async () => {
    setInstanceFileReader(async (directory, name) => {
      reads.push(`${directory}/${name}`)
      return { type: "binary", content: btoa("RIFF"), encoding: "base64", mimeType: "audio/wav" } as never
    })
    const host = mount([prompt, answer([{ path: "C:/n/sounds/alarm.wav", name: "alarm.wav" }])])
    await settle()
    const card = host.querySelector('[data-slot="native-sound"]')
    expect(card, "the sound card is shown").not.toBeNull()
    expect(card!.textContent).toContain("alarm.wav")
    expect(reads).toEqual(["C:/n/sounds/alarm.wav"])
    const holder = card!.querySelector(`.${PLAYER_CLASS}`)!
    const player = holder.querySelector("audio")!
    expect(player.controls).toBe(true)
    expect(player.autoplay, "history never plays by itself").toBe(false)
    expect(holder.querySelector("button")).not.toBeNull()
  })

  test("a turn with no sound shows no card", async () => {
    const host = mount([prompt, answer()])
    await settle()
    expect(host.querySelector('[data-slot="native-sounds"]')).toBeNull()
  })
})
