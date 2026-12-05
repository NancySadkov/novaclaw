import { afterEach, describe, expect, mock, test } from "bun:test"
import type { SessionMessage } from "@novaclaw/sdk/v2"
import { MarkedContext } from "@novaclaw/ui/context/marked"
import { createSignal } from "solid-js"
import { render } from "solid-js/web"
import { applySteerProvenance } from "@novaclaw/core/session/steer-provenance"

mock.module("../../session-ui/src/components/markdown-shiki.worker.ts?worker&url", () => ({ default: "worker.js" }))
const { NativeTranscript } = await import("@novaclaw/session-ui/v2/native-transcript")

let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  document.body.innerHTML = ""
})

const messages = [
  { id: "msg_user", type: "user", text: "Keep the complete log", time: { created: 1 } },
  {
    id: "msg_assistant",
    type: "assistant",
    agent: "hecate",
    model: { providerID: "spark", id: "current" },
    time: { created: 2, completed: 3 },
    content: [
      { id: "text_1", type: "text", text: "Durable output before leaving Chat" },
      {
        id: "call_1",
        type: "tool",
        name: "bash",
        time: { created: 4, ran: 5 },
        state: {
          status: "running",
          input: { command: "bun run test --only=typecheck" },
          structured: {},
          content: [],
        },
      },
    ],
  },
] as unknown as SessionMessage[]

function mount(
  onStopCommand?: (callID: string, reason: string) => void | Promise<void>,
  options?: {
    messages?: SessionMessage[]
    status?: unknown
    liveGeneratedTokens?: number
    directory?: string
    foldStateKey?: string
  },
) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  dispose = render(
    () => (
      <MarkedContext.Provider
        value={{ parser: { parse: async (text: string) => text }, resolveFile: () => undefined } as never}
      >
        <NativeTranscript
          messages={options?.messages ?? messages}
          foldStateKey={options?.foldStateKey}
          status={(options?.status ?? { type: "busy" }) as never}
          liveGeneratedTokens={options?.liveGeneratedTokens}
          directory={options?.directory}
          onStopCommand={onStopCommand}
        />
      </MarkedContext.Provider>
    ),
    host,
  )
  return host
}

describe("native transcript remount", () => {
  const toolStep = (id: string, names: string[], prose?: string) =>
    ({
      id,
      type: "assistant",
      agent: "iris",
      model: { providerID: "test", id: "test" },
      time: { created: 1, completed: 2 },
      content: [
        ...(prose ? [{ id: `${id}:text`, type: "text", text: prose }] : []),
        ...names.map((name, index) => ({
          id: `${id}:${index}`,
          type: "tool",
          name,
          time: { created: 1, completed: 2 },
          state: {
            status: "completed",
            input: { path: `${name}-${index}.txt`, command: "echo probe" },
            structured: {},
            content: [],
            outputPaths: [],
            result: "ok",
          },
        })),
      ],
    }) as unknown as SessionMessage

  test("a shell row wears the AGENT's title, and falls back for a row that predates the argument", async () => {
    const titled = toolStep("titled", ["bash"])
    const legacy = toolStep("legacy", ["bash"])
    for (const [step, input] of [
      [titled, { command: "bun test src/a.test.ts", title: "Run the schema tests" }],
      [legacy, { command: "bun test src/a.test.ts" }],
    ] as Array<[SessionMessage, Record<string, unknown>]>) {
      ;(step as unknown as { content: Array<{ state: { input: unknown } }> }).content[0]!.state.input = input
    }
    const host = mount(undefined, { messages: [titled], status: { type: "idle" } })
    expect(host.textContent).toContain("Run the schema tests")
    expect(host.textContent).not.toContain("Run tests")

    const fallback = mount(undefined, { messages: [legacy], status: { type: "idle" } })
    expect(fallback.textContent).toContain("Run tests")
  })

  test("folds consecutive tools across steps with per-tool counts and no single-use count", async () => {
    const host = mount(undefined, {
      messages: [
        toolStep("count-a", ["read", "read", "write"]),
        toolStep("count-b", ["read", "read", "read", "write", "write", "bash"]),
      ],
      status: { type: "idle" },
    })
    const fold = host.querySelector<HTMLDetailsElement>('[data-slot="native-tool-run"]')!
    expect(host.querySelectorAll('[data-slot="native-tool-run"]')).toHaveLength(1)
    expect(fold.open).toBe(false)
    expect(fold.querySelector("summary")?.textContent).toBe("Used Read 5x, Write 3x, Bash")
    fold.querySelector("summary")!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fold.open).toBe(true)
    expect(fold.querySelectorAll('[data-component="basic-tool-v2"]')).toHaveLength(9)
  })

  test("🔴 a failed probe is marked on that call, never on the run summary", () => {
    const step = toolStep("failed-probe", ["read", "read", "bash"]) as Extract<SessionMessage, { type: "assistant" }>
    const probe = step.content[1] as Extract<(typeof step.content)[number], { type: "tool" }>
    probe.state = {
      status: "error",
      input: { path: "missing.txt" },
      structured: {},
      content: [{ type: "text", text: "ENOENT" }],
      outputPaths: [],
      error: { type: "unknown", message: "missing.txt does not exist", _tag: "ToolFailure" },
    } as unknown as typeof probe.state
    const host = mount(undefined, { messages: [step], status: { type: "idle" } })
    const fold = host.querySelector<HTMLDetailsElement>('[data-slot="native-tool-run"]')!
    expect(fold.querySelector("summary")?.textContent).toBe("Used Read 2x, Bash")
    const marks = fold.querySelectorAll('[data-slot="native-tool-failed"]')
    expect(marks).toHaveLength(1)
    expect(marks[0]!.textContent).toBe("Failed")
    expect(marks[0]!.closest('[data-slot="native-tool-run-summary"]')).toBeNull()
  })

  test("a settled run with no failed call carries no failure marker anywhere", () => {
    const host = mount(undefined, {
      messages: [toolStep("all-good", ["read", "write", "bash"])],
      status: { type: "idle" },
    })
    expect(host.querySelector("summary")?.textContent).toBe("Used Read, Write, Bash")
    expect(host.querySelector('[data-slot="native-tool-failed"]')).toBeNull()
  })

  test("🔴 a failed shell command is marked on its own card, because a lone command has no run verdict", () => {
    const step = toolStep("failed-bash", ["bash"]) as Extract<SessionMessage, { type: "assistant" }>
    const command = step.content[0] as Extract<(typeof step.content)[number], { type: "tool" }>
    command.state = {
      status: "error",
      input: { command: "bun run missing", title: "Run a missing script" },
      structured: {},
      content: [{ type: "text", text: "bash interrupted, result unknown." }],
      outputPaths: [],
      error: { type: "unknown", message: "bash interrupted, result unknown.", _tag: "Interrupted" },
    } as unknown as typeof command.state
    const host = mount(undefined, { messages: [step], status: { type: "idle" } })
    const fold = host.querySelector<HTMLDetailsElement>('[data-slot="native-tool-run"]')!
    expect(fold.querySelector("summary")?.textContent).toBe("Used Bash")
    expect(fold.querySelector('[data-slot="native-tool-failed"]')?.textContent).toBe("Failed")
    expect(fold.textContent).toContain("Run a missing script")
  })

  test("a statement heads the tool calls it introduces, and a lone command is folded too", () => {
    const host = mount(undefined, {
      messages: [
        toolStep("before-prose", ["read", "read"]),
        toolStep("after-prose", ["write", "write"], "The files are ready."),
        toolStep("single-command", ["bash"], "Now run the check."),
      ],
      status: { type: "idle" },
    })
    const folds = [...host.querySelectorAll<HTMLDetailsElement>('[data-slot="native-tool-run"]')]
    expect(folds.map((fold) => fold.querySelector("summary")?.textContent)).toEqual([
      "Used Read 2x",
      "The files are ready. Used Write 2x",
      "Now run the check. Used Bash",
    ])
    for (const prose of host.querySelectorAll('[data-slot="native-assistant-text"]'))
      expect(prose.closest('[data-slot="native-tool-run"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-component="basic-tool-v2"]')).toHaveLength(5)
  })

  test("preserves an explicitly opened tool run through new steps and chat remount", async () => {
    const foldStateKey = "tool-run-expansion"
    const firstMessages = [toolStep("open-a", ["read", "read"])]
    const first = mount(undefined, { messages: firstMessages, foldStateKey, status: { type: "idle" } })
    first.querySelector<HTMLElement>('[data-slot="native-tool-run"] > summary')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    dispose?.()
    dispose = undefined
    first.remove()
    const next = mount(undefined, {
      messages: [...firstMessages, toolStep("open-b", ["write"])],
      foldStateKey,
      status: { type: "idle" },
    })
    const fold = next.querySelector<HTMLDetailsElement>('[data-slot="native-tool-run"]')!
    expect(fold.open).toBe(true)
    expect(fold.querySelector("summary")?.textContent).toBe("Used Read 2x, Write")
  })

  test("a running tool run stays open, and folds once it settles", async () => {
    const initial = toolStep("live-run", ["read", "write"]) as Extract<SessionMessage, { type: "assistant" }>
    const live = structuredClone(initial)
    const active = live.content[1] as Extract<(typeof live.content)[number], { type: "tool" }>
    active.state = { status: "running", input: { path: "live.txt" }, structured: {}, content: [] }
    const [items, setItems] = createSignal<SessionMessage[]>([live])
    const host = document.createElement("div")
    document.body.appendChild(host)
    dispose = render(
      () => (
        <MarkedContext.Provider
          value={{ parser: { parse: async (text: string) => text }, resolveFile: () => undefined } as never}
        >
          <NativeTranscript messages={items()} status={{ type: "busy" } as never} />
        </MarkedContext.Provider>
      ),
      host,
    )
    const liveFold = () => host.querySelector<HTMLDetailsElement>('[data-slot="native-tool-run"]')!
    const workingDot = () => host.querySelector('[data-slot="native-tool-run"] summary [role="status"]')
    expect(liveFold().open).toBe(true)
    expect(workingDot()).not.toBeNull()
    setItems([initial])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(liveFold().open).toBe(false)
    expect(workingDot()).toBeNull()
    liveFold().querySelector<HTMLElement>("summary")!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(liveFold().open).toBe(true)
    expect(host.textContent).toContain("write-1.txt")
  })

  test("keeps steering in the open work log and folds only after accepted exit", () => {
    const steered = [
      { id: "msg_user_start", type: "user", text: "Investigate the failure", time: { created: 1 } },
      {
        id: "msg_assistant_probe",
        type: "assistant",
        agent: "hecate",
        model: { providerID: "spark", id: "current" },
        time: { created: 2, completed: 5 },
        content: [
          {
            id: "call_probe",
            type: "tool",
            name: "bash",
            time: { created: 3, ran: 4, completed: 5 },
            state: {
              status: "completed",
              input: { command: "bun test" },
              structured: {},
              content: [],
              outputPaths: [],
              result: "still running",
            },
          },
        ],
      },
      { id: "msg_user_steer", type: "user", text: "Also inspect the event boundary", time: { created: 6 } },
    ] as unknown as SessionMessage[]

    const open = mount(undefined, { messages: steered, status: { type: "idle" } })
    expect(open.querySelectorAll('[data-slot="native-turn"]')).toHaveLength(1)
    expect(open.querySelector('[data-slot="native-turn-work"]')).toBeNull()
    expect(open.querySelector('[data-slot="native-turn-outcome"]')).toBeNull()

    dispose?.()
    dispose = undefined
    open.remove()
    const completed = mount(undefined, {
      messages: [
        ...steered,
        {
          id: "msg_assistant_exit",
          type: "assistant",
          agent: "hecate",
          model: { providerID: "spark", id: "current" },
          acceptedExit: { result: "The steered investigation is complete.", time: 9 },
          time: { created: 7, completed: 9 },
          content: [
            {
              id: "call_exit",
              type: "tool",
              name: "exit",
              time: { created: 8, ran: 8, completed: 9 },
              state: {
                status: "completed",
                input: { result: "The steered investigation is complete." },
                structured: {},
                content: [],
                outputPaths: [],
                result: "The steered investigation is complete.",
              },
            },
          ],
        } as unknown as SessionMessage,
      ],
      status: { type: "retry", attempt: 1, message: "Waiting for the environment to change…", next: 600_009 },
    })
    expect(completed.querySelectorAll('[data-slot="native-turn"]')).toHaveLength(1)
    expect(completed.querySelector('[data-slot="native-turn-work"]')).not.toBeNull()
    expect(completed.querySelector('[data-slot="native-turn-work"]')?.hasAttribute("open")).toBe(false)
    expect(completed.querySelector('[data-slot="native-turn-outcome"]')?.textContent).toContain(
      "The steered investigation is complete.",
    )
  })

  test("keeps the complete persisted turn visible after leaving and reopening Chat", async () => {
    const first = mount()
    expect(first.textContent).toContain("Keep the complete log")
    expect(first.textContent).toContain("Durable output before leaving Chat")
    expect(first.querySelector('[data-slot="native-turn-work"]')).toBeNull()

    dispose?.()
    dispose = undefined
    first.remove()
    let stoppedCall: string | undefined
    let stoppedFor: string | undefined
    const reopened = mount((callID, reason) => {
      stoppedCall = callID
      stoppedFor = reason
    })

    expect(reopened.textContent).toContain("Keep the complete log")
    expect(reopened.textContent).toContain("Durable output before leaving Chat")
    expect(reopened.querySelector('[data-slot="native-turn-work"]')).toBeNull()

    // The full command is intentionally folded, but remains expandable while it is running.
    ;(reopened.querySelector('[data-slot="basic-tool-v2-trigger"]') as HTMLElement).click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reopened.textContent).toContain("bun run test --only=typecheck")

    const input = reopened.querySelector('[data-slot="native-command-stop"] input') as HTMLInputElement
    const stop = reopened.querySelector('[data-slot="native-command-stop"] button') as HTMLButtonElement
    expect(stop.disabled).toBe(true)
    input.value = "it has made no progress"
    input.dispatchEvent(new Event("input", { bubbles: true }))
    expect(stop.disabled).toBe(false)
    stop.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stoppedCall).toBe("call_1")
    expect(stoppedFor).toBe("it has made no progress")
  })

  test("keeps the run token counter moving on the live Working line while a command runs", async () => {
    const startedAt = Date.now() - 1_000
    const host = mount(undefined, {
      liveGeneratedTokens: 321,
      status: {
        type: "busy",
        timing: { startedAt, phases: [], providerAttempts: [] },
      },
    })
    expect(host.querySelector('[data-slot="native-provider-status"]')).toBeNull()
    expect(host.querySelector('[data-slot="native-turn-receipt"]')).toBeNull()
    const live = host.querySelector('[data-slot="native-working"][data-live]')
    expect(live?.querySelector('[data-slot="native-turn-tokens"]')?.textContent).toBe("~321")
    expect(live?.querySelector('[data-slot="native-step-profile"]')).not.toBeNull()
  })

  test("🔴 reasoning is its own Reason step before the command, and the step's profiling opens from its icon", async () => {
    const nested = [
      { id: "msg_user_nested", type: "user", text: "Inspect it", time: { created: 1 } },
      {
        id: "msg_assistant_nested",
        type: "assistant",
        agent: "hecate",
        model: { providerID: "spark", id: "current" },
        time: { created: 2, completed: 8 },
        timing: {
          startedAt: 2,
          completedAt: 8,
          phases: [{ phase: "generation", startedAt: 3, completedAt: 5 }],
          providerAttempts: [],
        },
        tokens: { input: 10, output: 4, reasoning: 3, cache: { read: 0, write: 0 } },
        content: [
          {
            id: "reasoning_nested",
            type: "reasoning",
            text: "I should inspect the file.",
            time: { created: 3, completed: 4 },
          },
          {
            id: "call_nested",
            type: "tool",
            name: "bash",
            time: { created: 5, ran: 6, completed: 8 },
            state: {
              status: "completed",
              input: { command: "file sample.bin" },
              structured: {},
              content: [],
              outputPaths: [],
              result: "data",
            },
          },
        ],
      },
    ] as unknown as SessionMessage[]
    const host = mount(undefined, { messages: nested, status: { type: "idle" } })

    expect(host.querySelector('[data-slot="native-turn-receipt"]')).toBeNull()
    expect(host.querySelector('[data-slot="native-tool-prelude"]')).toBeNull()
    const summary = host.querySelector('[data-slot="native-tool-run-tools"]')?.textContent ?? ""
    expect(summary).toContain("Reason")
    expect(summary).toContain("Bash")
    const reason = host.querySelector<HTMLElement>('[data-slot="native-reasoning"]')!
    const command = host.querySelector<HTMLElement>('[data-slot="native-tool"]')!
    expect(reason).not.toBeNull()
    expect(reason.compareDocumentPosition(command) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(command.querySelector('[data-slot="native-step-profile"]'), "one icon per step, on its first row").toBeNull()
    const icon = reason.querySelector<HTMLElement>('[data-slot="native-step-profile"]')!
    expect(icon).not.toBeNull()
    icon.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const popup = document.querySelector('[data-component="native-step-profile-popup"]')
    expect(popup?.querySelector('[data-slot="native-turn-phase"]')?.textContent).toContain("Writing the answer")
  })

  test("shows elapsed and the enforced timeout for a running command", () => {
    const now = Date.now()
    const timedMessages = [
      { id: "msg_user_timed", type: "user", text: "Run it", time: { created: now - 10_000 } },
      {
        id: "msg_assistant_timed",
        type: "assistant",
        agent: "hecate",
        model: { providerID: "spark", id: "current" },
        time: { created: now - 9_000, completed: now - 8_000 },
        content: [
          {
            id: "call_bash",
            type: "tool",
            name: "bash",
            time: { created: now - 8_000, ran: now - 8_000 },
            state: { status: "running", input: { command: "bun test" }, structured: {}, content: [] },
          },
        ],
      },
    ] as unknown as SessionMessage[]
    const host = mount(undefined, { messages: timedMessages })
    const timings = [...host.querySelectorAll('[data-slot="basic-tool-v2-timing"]')].map((node) => node.textContent)
    expect(timings[0]).toMatch(/^[78]s \/ 120s$/)
  })

  test("reveals the absolute host path when a file edit is unfolded", async () => {
    const fileMessages = [
      { id: "msg_user_file", type: "user", text: "Update the note", time: { created: 1 } },
      {
        id: "msg_assistant_file",
        type: "assistant",
        agent: "hecate",
        model: { providerID: "spark", id: "current" },
        time: { created: 2, completed: 5 },
        content: [
          {
            id: "call_edit",
            type: "tool",
            name: "edit",
            time: { created: 3, ran: 4, completed: 5 },
            state: {
              status: "completed",
              input: { path: "drafts/browser-printing-wedge.md", oldString: "old", newString: "new" },
              structured: {},
              content: [],
            },
          },
        ],
      },
    ] as unknown as SessionMessage[]
    const host = mount(undefined, { messages: fileMessages, status: { type: "idle" }, directory: "C:\\Nova\\scratch" })
    ;(host.querySelector('[data-slot="basic-tool-v2-trigger"]') as HTMLElement).click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(host.querySelector('[data-slot="native-tool-path"]')?.textContent).toBe(
      "C:\\Nova\\scratch\\drafts\\browser-printing-wedge.md",
    )
  })

  test("🔴 an unfolded command survives the next agent step", async () => {
    const step = (id: string, toolID: string, created: number, command: string) =>
      ({
        id,
        type: "assistant",
        agent: "hecate",
        model: { providerID: "spark", id: "current" },
        time: { created, completed: created + 3 },
        content: [
          {
            id: toolID,
            type: "tool",
            name: "bash",
            time: { created: created + 1, ran: created + 2, completed: created + 3 },
            state: {
              status: "completed",
              input: { command },
              structured: {},
              content: [],
              outputPaths: [],
              result: "ok",
            },
          },
        ],
      }) as unknown as SessionMessage
    const [messages, setMessages] = createSignal<SessionMessage[]>([
      { id: "msg_user_step", type: "user", text: "Run the tests", time: { created: 1 } } as unknown as SessionMessage,
      step("msg_step_1", "call_step_1", 2, "bun test"),
    ])
    const host = document.createElement("div")
    document.body.appendChild(host)
    dispose = render(
      () => (
        <MarkedContext.Provider
          value={{ parser: { parse: async (text: string) => text }, resolveFile: () => undefined } as never}
        >
          <NativeTranscript messages={messages()} status={{ type: "idle" } as never} />
        </MarkedContext.Provider>
      ),
      host,
    )
    ;(host.querySelector('[data-slot="basic-tool-v2-trigger"]') as HTMLElement).click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(host.querySelectorAll('[data-slot="basic-tool-v2-content"]')).toHaveLength(1)

    setMessages([...messages(), step("msg_step_2", "call_step_2", 6, "bun run typecheck")])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(host.querySelectorAll('[data-slot="basic-tool-v2-content"]')).toHaveLength(1)
  })

  test("an unfolded command survives recreating the chat view", async () => {
    const foldStateKey = "native-transcript-remount-fold-state"
    const first = mount(undefined, { messages, status: { type: "idle" }, foldStateKey })
    ;(first.querySelector('[data-slot="basic-tool-v2-trigger"]') as HTMLElement).click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(first.querySelectorAll('[data-slot="basic-tool-v2-content"]')).toHaveLength(1)

    dispose?.()
    dispose = undefined
    first.remove()

    const reopened = mount(undefined, { messages, status: { type: "idle" }, foldStateKey })
    expect(reopened.querySelectorAll('[data-slot="basic-tool-v2-content"]')).toHaveLength(1)
  })

  test("todowrite is folded by default — the composer dock already carries the list", async () => {
    const todoMessages = [
      { id: "msg_user_todo", type: "user", text: "Plan it", time: { created: 1 } },
      {
        id: "msg_assistant_todo",
        type: "assistant",
        agent: "hecate",
        model: { providerID: "spark", id: "current" },
        time: { created: 2, completed: 5 },
        content: [
          {
            id: "call_todo",
            type: "tool",
            name: "todowrite",
            time: { created: 3, ran: 4, completed: 5 },
            state: {
              status: "completed",
              input: { todos: [{ content: "First", status: "completed" }, { content: "Second", status: "pending" }] },
              structured: {},
              content: [],
              outputPaths: [],
              result: "ok",
            },
          },
        ],
      },
    ] as unknown as SessionMessage[]
    const host = mount(undefined, { messages: todoMessages, status: { type: "idle" } })
    expect(host.querySelector('[data-slot="native-todos"]')).toBeNull()
    ;(host.querySelector('[data-slot="basic-tool-v2-trigger"]') as HTMLElement).click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(host.querySelectorAll('[data-slot="native-todo"]')).toHaveLength(2)
  })

  test("scratch cleanup warnings remain visible as folded Nudge rows with preservation instructions", async () => {
    const text = 'Scratch cleanup: "C:/scratch/iris/trash-list.txt" lists files older than 3 days. ' +
      "If you still need any of these files, touch them. If you need most of them, delete the ones you don't need " +
      "and then delete trash-list.txt."
    const host = mount(undefined, { messages: [{
      id: "msg_cleanup", type: "user", text: applySteerProvenance(text), time: { created: 1 },
    }] as SessionMessage[], status: { type: "idle" } })
    expect(host.querySelector('[data-slot="native-user"]')).toBeNull()
    const fold = host.querySelector<HTMLElement>('[data-slot="native-notice"][data-kind="steer"]')!
    expect(fold).not.toBeNull()
    expect(fold.hasAttribute("data-expanded")).toBe(false)
    fold.querySelector<HTMLElement>('[data-slot="basic-tool-v2-trigger"]')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fold.querySelector('[data-slot="native-notice-body"]')!.textContent).toContain(text)
    expect(fold.textContent).not.toContain("not a message from your user")
  })

  test("🔴 a stall notice is FOLDED — the instance is reporting silence, not the user speaking", async () => {
    const noticeMessages = [
      {
        id: "msg_stall_aris_theron_1",
        type: "user",
        text: "The message to theron you sent 31 minutes ago is still unanswered.",
        time: { created: 1 },
      },
    ] as unknown as SessionMessage[]
    const host = mount(undefined, { messages: noticeMessages, status: { type: "idle" } })
    expect(host.querySelector('[data-slot="native-user"]')).toBeNull()
    const row = host.querySelector<HTMLElement>('[data-slot="native-notice"]')
    expect(row).not.toBeNull()
    expect(row!.hasAttribute("data-expanded")).toBe(false)
    expect(row!.textContent).toContain("Nudge")
    expect(row!.textContent).toContain("still unanswered")
  })
})
