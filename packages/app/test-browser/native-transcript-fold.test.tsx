import { afterEach, describe, expect, mock, test } from "bun:test"
import type { SessionMessage } from "@novaclaw/sdk/v2"
import { MarkedContext } from "@novaclaw/ui/context/marked"
import { createSignal } from "solid-js"
import { render } from "solid-js/web"

mock.module("../../session-ui/src/components/markdown-shiki.worker.ts?worker&url", () => ({ default: "worker.js" }))
const { NativeTranscript } = await import("@novaclaw/session-ui/v2/native-transcript")

let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  document.body.innerHTML = ""
})

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

const user = (id: string, created: number) => ({ id, type: "user", text: "Go on", time: { created } })

const thought = (id: string, created: number, options: { completed?: number; timing?: boolean; thinking?: boolean } = {}) => ({
  id,
  type: "assistant",
  agent: "lyra",
  model: { providerID: "spark", id: "current" },
  time: { created, ...(options.completed === undefined ? {} : { completed: options.completed }) },
  ...(options.timing
    ? {
        timing: {
          startedAt: created,
          ...(options.completed === undefined ? {} : { completedAt: options.completed }),
          phases: [],
          providerAttempts: [],
        },
      }
    : {}),
  content: [
    { id: "reasoning-0", type: "reasoning", text: `Thinking in ${id}.`, time: { created, completed: created + 1 } },
    ...(options.thinking ? [] : [{ id: "text-0", type: "text", text: `Answer from ${id}.` }]),
  ],
})

const mount = (messages: () => SessionMessage[], status: () => unknown) => {
  const host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(
    () => (
      <MarkedContext.Provider value={{ parser: { parse: async (text: string) => text }, resolveFile: () => undefined } as never}>
        <NativeTranscript messages={messages()} foldStateKey="fold-test" status={status() as never} />
      </MarkedContext.Provider>
    ),
    host,
  )
  return host
}

const reasonRow = (host: HTMLElement, messageID: string) =>
  host.querySelector<HTMLElement>(`[data-message-id="${messageID}"] [data-slot="native-reasoning"]`)!
const isOpen = (row: HTMLElement) => row.hasAttribute("data-expanded")

describe("folds you open stay open", () => {
  test("🔴 unfolding one reply's Reason row opens only that one, and it stays open while the next reply streams", async () => {
    const [messages, setMessages] = createSignal([user("u1", 1), thought("a1", 2, { completed: 3 }), thought("a2", 4, { completed: 5 })] as unknown as SessionMessage[])
    const host = mount(messages, () => ({ type: "idle" }))
    expect(isOpen(reasonRow(host, "a1"))).toBe(false)
    reasonRow(host, "a1").querySelector<HTMLElement>('[data-slot="basic-tool-v2-trigger"]')!.click()
    await tick()
    expect(isOpen(reasonRow(host, "a1"))).toBe(true)
    expect(isOpen(reasonRow(host, "a2"))).toBe(false)
    setMessages([...messages(), user("u2", 6), thought("a3", 7)] as unknown as SessionMessage[])
    await tick()
    setMessages(messages().map((message) => (message.id === "a3" ? { ...message, time: { created: 7, completed: 9 } } : message)) as SessionMessage[])
    await tick()
    expect(isOpen(reasonRow(host, "a1"))).toBe(true)
    expect(isOpen(reasonRow(host, "a3"))).toBe(false)
  })
})

describe("profiling lives on the steps, not in a Details fold", () => {
  test("🔴 a live turn shows one Working line with its timing icon, and every finished step carries the icon on its first row", async () => {
    const [messages, setMessages] = createSignal([user("u1", 1), thought("a1", 2, { timing: true, thinking: true })] as unknown as SessionMessage[])
    const status = { type: "busy", timing: { startedAt: 1, phases: [], providerAttempts: [] } }
    const host = mount(messages, () => status)
    const live = host.querySelector('[data-slot="native-working"][data-live]')
    expect(live, "the live turn says it is working").not.toBeNull()
    expect(live!.querySelector('[data-slot="native-step-profile"]'), "the live line has its timing icon").not.toBeNull()
    expect(host.querySelector('[data-slot="native-turn-receipt"]'), "the Details fold is gone").toBeNull()
    setMessages([
      user("u1", 1),
      thought("a1", 2, { completed: 3, timing: true, thinking: true }),
      thought("a2", 4, { completed: 6, timing: true }),
    ] as unknown as SessionMessage[])
    await tick()
    for (const id of ["a1", "a2"])
      expect(
        reasonRow(host, id).querySelector('[data-slot="native-step-profile"]'),
        `step ${id} carries its timing icon on its Reason row`,
      ).not.toBeNull()
    expect(host.querySelector('[data-slot="native-turn-receipt"]')).toBeNull()
  })
})
