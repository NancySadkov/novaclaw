import { describe, expect, test } from "bun:test"
import type { SessionMessage, V2Event } from "@novaclaw/sdk/v2"
import {
  OPTIMISTIC_METADATA_KEY,
  unqueuedPending,
  activeAssistant,
  appendMessage,
  applySessionNextEvent,
  findAssistant,
  isInFlightAssistant,
  mergeNativeMessages,
} from "./message-fold"

test("a running tool remains in-flight even if its assistant timestamp was already completed", () => {
  const message = assistantMsg("msg_tool", 1, { completed: 2 }) as Extract<SessionMessage, { type: "assistant" }>
  message.content.push({
    type: "tool",
    id: "call_1",
    name: "bash",
    time: { created: 1, ran: 2 },
    state: { status: "running", input: { command: "bun test" }, structured: {}, content: [] },
  } as never)
  expect(isInFlightAssistant(message)).toBe(true)
})

function ev(type: string, data: Record<string, unknown>): V2Event {
  return { id: `evt_${type}`, type, data } as unknown as V2Event
}

function fold(messages: SessionMessage[], ...events: V2Event[]): SessionMessage[] {
  for (const event of events) applySessionNextEvent(messages, event)
  return messages
}

const MODEL = { providerID: "spark", id: "qwen3.6-35b" }
const prompted = (sessionID: string, messageID: string, text: string, ts = 1) =>
  ev("session.next.prompted", { timestamp: ts, sessionID, messageID, prompt: { text, files: [], agents: [] } })
const stepStarted = (sessionID: string, assistantMessageID: string, ts = 2) =>
  ev("session.next.step.started", { timestamp: ts, sessionID, assistantMessageID, agent: "build", model: MODEL })

const userMsg = (id: string, created: number, text = "hi") =>
  ({ id, type: "user", text, time: { created } }) as SessionMessage
const assistantMsg = (id: string, created: number, opts?: { completed?: number; text?: string }) =>
  ({
    id,
    type: "assistant",
    agent: "build",
    model: MODEL,
    content: opts?.text !== undefined ? [{ type: "text", id: `${id}-t`, text: opts.text }] : [],
    time: { created, completed: opts?.completed },
  }) as SessionMessage
const reverted = (sessionID: string, messageID: string) =>
  ev("session.next.revert.committed", { timestamp: 9, sessionID, messageID })

describe("appendMessage", () => {
  test("appends oldest-first and dedups by id", () => {
    const messages: SessionMessage[] = []
    const a = { id: "msg_a", type: "system", text: "a", time: { created: 1 } } as SessionMessage
    const b = { id: "msg_b", type: "system", text: "b", time: { created: 2 } } as SessionMessage
    appendMessage(messages, a)
    appendMessage(messages, b)
    appendMessage(messages, a)
    expect(messages.map((m) => m.id)).toEqual(["msg_a", "msg_b"])
  })
})

describe("applySessionNextEvent", () => {
  test("a live unanswered-message reminder is a harness notice", () => {
    const messages = fold([], prompted("ses_aris", "msg_stall_aris_theron", "Still unanswered."))
    expect(messages).toMatchObject([{
      id: "msg_stall_aris_theron",
      type: "synthetic",
      sessionID: "ses_aris",
      text: "Still unanswered.",
    }])
  })
  test("exit.accepted marks the exact assistant immediately on the live stream", () => {
    const messages = [assistantMsg("msg_1", 1, { completed: 2 }), assistantMsg("msg_2", 3, { completed: 4 })]
    fold(
      messages,
      ev("session.next.exit.accepted", {
        timestamp: 5,
        sessionID: "s",
        messageID: "msg_1",
        result: "First work unit complete.",
      }),
    )
    const first = messages[0]
    const second = messages[1]
    expect(first?.type === "assistant" ? first.acceptedExit : undefined).toEqual({
      result: "First work unit complete.",
      time: 5,
    })
    expect(second?.type === "assistant" ? second.acceptedExit : undefined).toBeUndefined()
  })

  test("revert.committed prunes messages after the boundary, keeping the boundary itself", () => {
    const messages = [userMsg("msg_1", 1), assistantMsg("msg_2", 2), userMsg("msg_3", 3), assistantMsg("msg_4", 4)]
    fold(messages, reverted("s", "msg_2"))
    expect(messages.map((m) => m.id)).toEqual(["msg_1", "msg_2"])
  })

  test("revert.committed with the before-everything sentinel (msg_) clears the whole transcript", () => {
    const messages = [userMsg("msg_1", 1), assistantMsg("msg_2", 2)]
    fold(messages, reverted("s", "msg_"))
    expect(messages).toHaveLength(0)
  })

  test("prompted → user message", () => {
    const messages = fold([], prompted("s", "msg_u", "hello"))
    expect(messages).toHaveLength(1)
    const user = messages[0]!
    expect(user.type).toBe("user")
    if (user.type === "user") {
      expect(user.text).toBe("hello")
      expect(user.time.created).toBe(1)
    }
  })

  test("a peer prompt becomes a first-class colleague operation, never the owner's user row", () => {
    const messages = fold(
      [],
      ev("session.next.prompted", {
        timestamp: 4,
        sessionID: "s",
        messageID: "msg_peer",
        prompt: {
          text: "The audit is complete.",
          files: [],
          agents: [],
          origin: {
            via: "agent",
            relation: "peer",
            label: "Nova",
            sessionID: "ses_nova",
            turn: "answer",
            conversation: "colconv_1",
          },
        },
      }),
    )

    expect(messages).toEqual([
      {
        id: "msg_peer",
        type: "colleague",
        sender: "Nova",
        senderSessionID: "ses_nova",
        turn: "answer",
        text: "The audit is complete.",
        conversation: "colconv_1",
        time: { created: 4 },
      },
    ])
  })

  test("synthetic Device refusal preserves its structured one-click repair", () => {
    const messages = fold(
      [],
      ev("session.next.synthetic", {
        timestamp: 2,
        sessionID: "ses_test",
        messageID: "msg_device",
        text: "Device pin is incompatible.",
        repair: { type: "unpin-device", device: "spark" },
      }),
    )
    expect(messages[0]).toMatchObject({
      type: "synthetic",
      sessionID: "ses_test",
      repair: { type: "unpin-device", device: "spark" },
    })
  })

  test("builds an assistant turn: step → text stream → tool → step.ended", () => {
    const messages = fold(
      [],
      stepStarted("s", "msg_a", 2),
      ev("session.next.text.started", { timestamp: 3, sessionID: "s", assistantMessageID: "msg_a", textID: "t1" }),
      ev("session.next.text.delta", {
        timestamp: 4,
        sessionID: "s",
        assistantMessageID: "msg_a",
        textID: "t1",
        delta: "Hel",
      }),
      ev("session.next.text.delta", {
        timestamp: 5,
        sessionID: "s",
        assistantMessageID: "msg_a",
        textID: "t1",
        delta: "lo",
      }),
      ev("session.next.text.ended", {
        timestamp: 6,
        sessionID: "s",
        assistantMessageID: "msg_a",
        textID: "t1",
        text: "Hello",
      }),
      ev("session.next.tool.input.started", {
        timestamp: 7,
        sessionID: "s",
        assistantMessageID: "msg_a",
        callID: "c1",
        name: "read",
      }),
      ev("session.next.tool.input.delta", {
        timestamp: 8,
        sessionID: "s",
        assistantMessageID: "msg_a",
        callID: "c1",
        delta: '{"path":1}',
      }),
      ev("session.next.tool.called", {
        timestamp: 9,
        sessionID: "s",
        assistantMessageID: "msg_a",
        callID: "c1",
        tool: "read",
        input: { path: 1 },
        provider: { executed: true },
      }),
      ev("session.next.tool.success", {
        timestamp: 10,
        sessionID: "s",
        assistantMessageID: "msg_a",
        callID: "c1",
        structured: { ok: true },
        content: [],
        provider: { executed: true },
      }),
      ev("session.next.step.ended", {
        timestamp: 11,
        sessionID: "s",
        assistantMessageID: "msg_a",
        finish: "stop",
        cost: 0.01,
        tokens: { input: 10, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
      }),
    )

    const assistant = findAssistant(messages, "msg_a")!
    expect(assistant).toBeDefined()
    expect(assistant.time.completed).toBe(11)
    expect(assistant.finish).toBe("stop")
    expect(assistant.tokens?.output).toBe(20)
    expect(assistant.content).toHaveLength(2)

    const text = assistant.content[0]!
    expect(text.type).toBe("text")
    if (text.type === "text") expect(text.text).toBe("Hello")

    const tool = assistant.content[1]!
    expect(tool.type).toBe("tool")
    if (tool.type === "tool") {
      expect(tool.state.status).toBe("completed")
      if (tool.state.status === "completed") {
        expect(tool.state.structured).toEqual({ ok: true })
        expect(tool.state.outputPaths).toEqual([])
      }
    }
    expect(activeAssistant(messages)).toBeUndefined()
  })

  test("orders oldest-first and completes the prior assistant on a new step", () => {
    const messages = fold(
      [],
      prompted("s", "msg_u", "hi", 1),
      stepStarted("s", "msg_a1", 2),
      stepStarted("s", "msg_a2", 5),
    )
    expect(messages.map((m) => m.id)).toEqual(["msg_u", "msg_a1", "msg_a2"])
    expect(findAssistant(messages, "msg_a1")!.time.completed).toBe(5)
    expect(findAssistant(messages, "msg_a2")!.time.completed).toBeUndefined()
    expect(activeAssistant(messages)!.id).toBe("msg_a2")
  })

  test("is idempotent on repeated prompted / step ids (mid-turn reload safe)", () => {
    const messages = fold(
      [],
      prompted("s", "msg_u", "hi"),
      prompted("s", "msg_u", "hi"),
      stepStarted("s", "msg_a"),
      stepStarted("s", "msg_a"),
    )
    expect(messages.map((m) => m.id)).toEqual(["msg_u", "msg_a"])
    expect(activeAssistant(messages)!.id).toBe("msg_a")
  })

  test("shell start → ended records output and completion", () => {
    const messages = fold(
      [],
      ev("session.next.shell.started", {
        timestamp: 1,
        sessionID: "s",
        messageID: "msg_sh",
        callID: "c1",
        command: "ls",
      }),
      ev("session.next.shell.ended", { timestamp: 2, sessionID: "s", callID: "c1", output: "file.txt" }),
    )
    const shell = messages[0]!
    expect(shell.type).toBe("shell")
    if (shell.type === "shell") {
      expect(shell.output).toBe("file.txt")
      expect(shell.time.completed).toBe(2)
    }
  })

  test("reasoning start → delta → ended accumulates then finalizes text", () => {
    const messages = fold(
      [],
      stepStarted("s", "msg_a"),
      ev("session.next.reasoning.started", {
        timestamp: 3,
        sessionID: "s",
        assistantMessageID: "msg_a",
        reasoningID: "r1",
      }),
      ev("session.next.reasoning.delta", {
        timestamp: 4,
        sessionID: "s",
        assistantMessageID: "msg_a",
        reasoningID: "r1",
        delta: "th",
      }),
      ev("session.next.reasoning.delta", {
        timestamp: 5,
        sessionID: "s",
        assistantMessageID: "msg_a",
        reasoningID: "r1",
        delta: "ink",
      }),
      ev("session.next.reasoning.ended", {
        timestamp: 6,
        sessionID: "s",
        assistantMessageID: "msg_a",
        reasoningID: "r1",
        text: "think",
      }),
    )
    const reasoning = findAssistant(messages, "msg_a")!.content[0]!
    expect(reasoning.type).toBe("reasoning")
    if (reasoning.type === "reasoning") {
      expect(reasoning.text).toBe("think")
      expect(reasoning.time?.completed).toBe(6)
    }
  })

  test("🔴 a live piece that arrives after the checkpoint covering it is not written twice", () => {
    const base = { sessionID: "s", assistantMessageID: "msg_a" }
    const messages = fold(
      [],
      stepStarted("s", "msg_a"),
      ev("session.next.text.started", { timestamp: 3, ...base, textID: "t1" }),
      ev("session.next.text.delta", { timestamp: 4, ...base, textID: "t1", offset: 0, delta: "when the light comes" }),
      ev("session.next.text.progress", {
        timestamp: 5,
        ...base,
        textID: "t1",
        offset: 0,
        delta: "when the light comes through the curtains",
      }),
      ev("session.next.text.delta", { timestamp: 5, ...base, textID: "t1", offset: 20, delta: " through the curtains" }),
      ev("session.next.text.delta", { timestamp: 6, ...base, textID: "t1", offset: 41, delta: " before coffee." }),
      ev("session.next.reasoning.started", { timestamp: 7, ...base, reasoningID: "r1" }),
      ev("session.next.reasoning.progress", { timestamp: 8, ...base, reasoningID: "r1", offset: 0, delta: "thinking" }),
      ev("session.next.reasoning.delta", { timestamp: 8, ...base, reasoningID: "r1", offset: 0, delta: "thinking" }),
      ev("session.next.tool.input.started", { timestamp: 9, ...base, callID: "c1", name: "read" }),
      ev("session.next.tool.input.progress", { timestamp: 10, ...base, callID: "c1", offset: 0, delta: '{"a":1}' }),
      ev("session.next.tool.input.delta", { timestamp: 10, ...base, callID: "c1", offset: 4, delta: "1}" }),
    )
    const content = findAssistant(messages, "msg_a")!.content
    const text = content.find((part) => part.type === "text")
    const reasoning = content.find((part) => part.type === "reasoning")
    const tool = content.find((part) => part.type === "tool")
    expect(text?.type === "text" ? text.text : undefined).toBe("when the light comes through the curtains before coffee.")
    expect(reasoning?.type === "reasoning" ? reasoning.text : undefined).toBe("thinking")
    expect(tool?.type === "tool" && tool.state.status === "pending" ? tool.state.input : undefined).toBe('{"a":1}')
  })

  test("durable stream checkpoints converge after reconnect without duplicating live deltas", () => {
    const messages = fold(
      [],
      stepStarted("s", "msg_a"),
      ev("session.next.text.started", {
        timestamp: 3,
        sessionID: "s",
        assistantMessageID: "msg_a",
        textID: "t1",
      }),
      ev("session.next.text.delta", {
        timestamp: 4,
        sessionID: "s",
        assistantMessageID: "msg_a",
        textID: "t1",
        delta: "hello",
      }),
      ev("session.next.text.progress", {
        timestamp: 5,
        sessionID: "s",
        assistantMessageID: "msg_a",
        textID: "t1",
        offset: 0,
        delta: "hello",
      }),
      ev("session.next.text.progress", {
        timestamp: 6,
        sessionID: "s",
        assistantMessageID: "msg_a",
        textID: "t1",
        offset: 5,
        delta: " world",
      }),
    )
    const text = findAssistant(messages, "msg_a")!.content[0]!
    expect(text.type).toBe("text")
    if (text.type === "text") expect(text.text).toBe("hello world")

    const reconnect = fold(
      [],
      stepStarted("s", "msg_b"),
      ev("session.next.tool.input.started", {
        timestamp: 7,
        sessionID: "s",
        assistantMessageID: "msg_b",
        callID: "c1",
        name: "read",
      }),
      ev("session.next.tool.input.progress", {
        timestamp: 8,
        sessionID: "s",
        assistantMessageID: "msg_b",
        callID: "c1",
        offset: 0,
        delta: '{"path":"a"}',
      }),
      ev("session.next.reasoning.started", {
        timestamp: 9,
        sessionID: "s",
        assistantMessageID: "msg_b",
        reasoningID: "r1",
      }),
      ev("session.next.reasoning.progress", {
        timestamp: 10,
        sessionID: "s",
        assistantMessageID: "msg_b",
        reasoningID: "r1",
        offset: 0,
        delta: "checking",
      }),
    )
    const assistant = findAssistant(reconnect, "msg_b")!
    const tool = assistant.content[0]!
    const reasoning = assistant.content[1]!
    expect(tool.type).toBe("tool")
    if (tool.type === "tool" && tool.state.status === "pending") expect(tool.state.input).toBe('{"path":"a"}')
    expect(reasoning.type).toBe("reasoning")
    if (reasoning.type === "reasoning") expect(reasoning.text).toBe("checking")
  })

  test("tool.failed transitions a running tool to error", () => {
    const messages = fold(
      [],
      stepStarted("s", "msg_a"),
      ev("session.next.tool.input.started", {
        timestamp: 3,
        sessionID: "s",
        assistantMessageID: "msg_a",
        callID: "c1",
        name: "bash",
      }),
      ev("session.next.tool.called", {
        timestamp: 4,
        sessionID: "s",
        assistantMessageID: "msg_a",
        callID: "c1",
        tool: "bash",
        input: {},
        provider: { executed: true },
      }),
      ev("session.next.tool.failed", {
        timestamp: 5,
        sessionID: "s",
        assistantMessageID: "msg_a",
        callID: "c1",
        error: { type: "unknown", message: "boom" },
        provider: { executed: true },
      }),
    )
    const tool = findAssistant(messages, "msg_a")!.content[0]!
    expect(tool.type).toBe("tool")
    if (tool.type === "tool") {
      expect(tool.state.status).toBe("error")
      if (tool.state.status === "error") expect(tool.state.error.message).toBe("boom")
    }
  })

  test("compaction stays visible from start through durable progress and completion", () => {
    const messages = fold(
      [],
      ev("session.next.compaction.started", {
        timestamp: 1,
        sessionID: "s",
        messageID: "msg_c",
        reason: "manual",
      }),
      ev("session.next.compaction.granted", {
        timestamp: 2,
        sessionID: "s",
        messageID: "msg_c",
      }),
      ev("session.next.compaction.delta", {
        timestamp: 2,
        sessionID: "s",
        messageID: "msg_c",
        text: "1234",
      }),
      ev("session.next.compaction.progress", {
        timestamp: 3,
        sessionID: "s",
        messageID: "msg_c",
        generatedChars: 12,
      }),
      ev("session.next.compaction.ended", {
        timestamp: 11,
        sessionID: "s",
        messageID: "msg_c",
        reason: "manual",
        text: "the summary",
        recent: "recent tail",
        prefixSeq: 0,
        prefixHash: "hash",
        generatedChars: 20,
      }),
    )
    expect(messages).toHaveLength(1)
    const compaction = messages[0]!
    expect(compaction.type).toBe("compaction")
    if (compaction.type === "compaction") {
      expect(compaction.generatedChars).toBe(20)
      expect(compaction.time).toEqual({ created: 1, completed: 11 })
      expect(compaction.summary).toBe("the summary")
      expect(compaction.recent).toBe("recent tail")
    }
  })

  test("a pass is `queued` until it is granted, and only then `running`", () => {
    const started = fold(
      [],
      ev("session.next.compaction.started", { timestamp: 1, sessionID: "s", messageID: "msg_q", reason: "auto" }),
    )
    expect(started[0]).toMatchObject({ type: "compaction-status", status: "queued" })

    const granted = fold(
      started,
      ev("session.next.compaction.granted", { timestamp: 2, sessionID: "s", messageID: "msg_q" }),
    )
    expect(granted[0]).toMatchObject({ type: "compaction-status", status: "running" })
  })

  test("ignores non-transcript session.next events and unrelated events", () => {
    const messages = fold(
      [],
      ev("session.next.moved", { timestamp: 1, sessionID: "s", location: { directory: "/x" } }),
      ev("session.next.prompt.admitted", {
        timestamp: 1,
        sessionID: "s",
        messageID: "msg_u",
        prompt: { text: "x" },
        delivery: "queue",
      }),
      ev("session.next.prompt.cancelled", {
        timestamp: 2,
        sessionID: "s",
        messageID: "msg_u",
      }),
      ev("session.status", { sessionID: "s", status: { type: "idle" } }),
    )
    expect(messages).toHaveLength(0)
  })
})

describe("mergeNativeMessages", () => {
  test("bootstrap: sorts a fetched page oldest-first", () => {
    const result = mergeNativeMessages([], [userMsg("msg_2", 2), userMsg("msg_1", 1)])
    expect(result.map((m) => m.id)).toEqual(["msg_1", "msg_2"])
  })

  test("orders by the durable sequence, NOT by acceptance time", () => {
    const answer = { ...assistantMsg("msg_b", 1786429040726, { completed: 1786429041000 }), seq: 26 } as SessionMessage
    const queued = { ...userMsg("msg_c", 1786429035227, "Also mention the TLB."), seq: 47 } as SessionMessage
    const prompt = { ...userMsg("msg_a", 1786429033197, "600-word explanation"), seq: 24 } as SessionMessage

    const merged = mergeNativeMessages([], [queued, answer, prompt])
    expect(merged.map((m) => m.id)).toEqual(["msg_a", "msg_b", "msg_c"])
  })

  test("a spawned session's stale prompt timestamp does not drag it to the top", () => {
    const old = { ...userMsg("msg_task", 1784587644222, "Do the subtask"), seq: 26 } as SessionMessage
    const notice = {
      ...assistantMsg("msg_earlier", 1786070022492, { completed: 1786070022500 }),
      seq: 23,
    } as SessionMessage
    expect(mergeNativeMessages([], [old, notice]).map((m) => m.id)).toEqual(["msg_earlier", "msg_task"])
  })

  test("an UNSEQUENCED live message still lands after the settled page it follows", () => {
    const settled = { ...assistantMsg("msg_1", 1000, { completed: 1100 }), seq: 5 } as SessionMessage
    const inFlight = assistantMsg("msg_2", 1200)
    expect(mergeNativeMessages([inFlight], [settled]).map((m) => m.id)).toEqual(["msg_1", "msg_2"])
  })

  test("a live message adopts the durable sequence when an equal fetch proves it persisted", () => {
    const live = userMsg("msg_1", 1)
    const fetched = { ...userMsg("msg_1", 1), seq: 7 } as SessionMessage
    const merged = mergeNativeMessages([live], [fetched], { authoritative: true, asOf: 100 })

    expect(merged[0], "identity is preserved, so the transcript is not rebuilt").toBe(live)
    expect(merged[0]!.seq, "without its sequence it would sort below every later message").toBe(7)
  })

  test("a live in-flight copy that wins a reconcile still adopts the fetched sequence", () => {
    const live = assistantMsg("msg_1", 1, { text: "streaming" })
    const fetched = { ...assistantMsg("msg_1", 1, { text: "" }), seq: 9 } as SessionMessage
    const merged = mergeNativeMessages([live], [fetched], { authoritative: true, asOf: 100 })

    expect(merged[0], "the live deltas win over a lagging fetch").toBe(live)
    expect(merged[0]!.seq).toBe(9)
  })

  test("🔴 an already-settled message that never carried a sequence does not jump to the end", () => {
    const orphan = userMsg("msg_old", 100)
    const later = { ...userMsg("msg_new", 200), seq: 2 } as SessionMessage

    expect(
      mergeNativeMessages([orphan], [later]).map((m) => m.id),
      "a missing sequence on a settled row must fall back to its created time, not claim newest",
    ).toEqual(["msg_old", "msg_new"])
  })

  test("falls back to created then id when nothing carries a sequence", () => {
    const result = mergeNativeMessages([], [userMsg("msg_b", 2), userMsg("msg_a", 1)])
    expect(result.map((m) => m.id)).toEqual(["msg_a", "msg_b"])
  })

  test("loadMore: unions an older page ahead of the current tail", () => {
    const current = [assistantMsg("msg_9", 9, { completed: 9 })]
    const older = [userMsg("msg_1", 1), assistantMsg("msg_2", 2, { completed: 2 })]
    expect(mergeNativeMessages(current, older).map((m) => m.id)).toEqual(["msg_1", "msg_2", "msg_9"])
  })

  test("authoritative reconcile drops rows the server deleted inside the fetched range", () => {
    const current = [userMsg("msg_1", 1), assistantMsg("msg_2", 2, { completed: 2 }), userMsg("msg_3", 3)]
    const fetched = [userMsg("msg_1", 1)]
    const merged = mergeNativeMessages(current, fetched, { authoritative: true, asOf: 100 })
    expect(merged.map((m) => m.id)).toEqual(["msg_1"])
  })

  test("a fully reverted session clears on an authoritative empty fetch", () => {
    const current = [userMsg("msg_1", 1), assistantMsg("msg_2", 2, { completed: 2 })]
    expect(mergeNativeMessages(current, [], { authoritative: true, asOf: 100 })).toEqual([])
  })

  test("authority is bounded by the fetched range — an older page is NOT dropped", () => {
    const current = [userMsg("msg_1", 1), assistantMsg("msg_8", 8, { completed: 8 })]
    const fetched = [assistantMsg("msg_8", 8, { completed: 8 }), userMsg("msg_9", 9)]
    const merged = mergeNativeMessages(current, fetched, { authoritative: true, asOf: 100 })
    expect(merged.map((m) => m.id)).toEqual(["msg_1", "msg_8", "msg_9"])
  })

  test("a row that arrived AFTER the fetch started survives the reconcile", () => {
    const current = [userMsg("msg_1", 1), userMsg("msg_5", 50)]
    const fetched = [userMsg("msg_1", 1)]
    const merged = mergeNativeMessages(current, fetched, { authoritative: true, asOf: 10 })
    expect(merged.map((m) => m.id)).toEqual(["msg_1", "msg_5"])
  })

  test("an in-flight assistant is never dropped by a reconcile", () => {
    const current = [userMsg("msg_1", 1), assistantMsg("msg_2", 2, { text: "streaming" })]
    const merged = mergeNativeMessages(current, [userMsg("msg_1", 1)], { authoritative: true, asOf: 100 })
    expect(merged.map((m) => m.id)).toEqual(["msg_1", "msg_2"])
  })

  test("a PAGED load stays a union — it may not drop anything", () => {
    const current = [userMsg("msg_1", 1), userMsg("msg_2", 2)]
    const merged = mergeNativeMessages(current, [userMsg("msg_1", 1)])
    expect(merged.map((m) => m.id)).toEqual(["msg_1", "msg_2"])
  })

  test("settled conflict: the fetched copy wins", () => {
    const current = [assistantMsg("msg_a", 1, { completed: 1, text: "stale" })]
    const fetched = [assistantMsg("msg_a", 1, { completed: 1, text: "fresh" })]
    const merged = mergeNativeMessages(current, fetched)
    expect(merged).toHaveLength(1)
    const a = merged[0]!
    if (a.type === "assistant" && a.content[0]?.type === "text") expect(a.content[0].text).toBe("fresh")
  })

  test("an equal reconcile preserves message identity instead of rebuilding the transcript", () => {
    const current = [
      userMsg("msg_1", 1, "same prompt"),
      assistantMsg("msg_2", 2, { completed: 3, text: "same answer" }),
    ]
    const fetched = structuredClone(current)
    const merged = mergeNativeMessages(current, fetched, { authoritative: true, asOf: 100 })

    expect(merged).not.toBe(current)
    expect(merged[0]).toBe(current[0])
    expect(merged[1]).toBe(current[1])
  })

  test("in-flight assistant: the current copy wins (live deltas preserved over a lagging fetch)", () => {
    const current = [assistantMsg("msg_a", 1, { text: "Hello (live)" })]
    const fetched = [assistantMsg("msg_a", 1, { text: "" })]
    const merged = mergeNativeMessages(current, fetched)
    const a = merged[0]!
    if (a.type === "assistant" && a.content[0]?.type === "text") expect(a.content[0].text).toBe("Hello (live)")
  })

  test("a completed current assistant wins over an incomplete fetched snapshot", () => {
    const current = [assistantMsg("msg_a", 1, { completed: 2, text: "final" })]
    const fetched = [assistantMsg("msg_a", 1, { text: "partial" })]
    const merged = mergeNativeMessages(current, fetched)
    const a = merged[0]!
    if (a.type === "assistant" && a.content[0]?.type === "text") expect(a.content[0].text).toBe("final")
    if (a.type === "assistant") expect(a.time.completed).toBe(2)
  })

  test("current-only in-flight tail is preserved when the fetch page omits it", () => {
    const current = [userMsg("msg_1", 1), assistantMsg("msg_2", 2)]
    const fetched = [userMsg("msg_1", 1)]
    expect(mergeNativeMessages(current, fetched).map((m) => m.id)).toEqual(["msg_1", "msg_2"])
  })

  test("stale in-flight assistant: a COMPLETED fetched copy wins (heals missed step/reasoning.ended)", () => {
    const current = [assistantMsg("msg_a", 1, { text: "partial (live)" })]
    const fetched = [assistantMsg("msg_a", 1, { completed: 5, text: "full (persisted)" })]
    const merged = mergeNativeMessages(current, fetched)
    expect(merged).toHaveLength(1)
    const a = merged[0]!
    expect(a.type === "assistant" && a.time.completed).toBe(5)
    if (a.type === "assistant" && a.content[0]?.type === "text") expect(a.content[0].text).toBe("full (persisted)")
  })
})

describe("unqueuedPending — the duplicate the owner saw on a packaged build", () => {
  test("drops a queued row whose message is already in the transcript", () => {
    const pending = [{ id: "msg_hi", text: "hi" }]
    expect(unqueuedPending(pending, [{ id: "msg_hi" }])).toEqual([])
  })

  test("keeps a queued row the transcript does not have yet", () => {
    const pending = [{ id: "msg_second", text: "and this" }]
    expect(unqueuedPending(pending, [{ id: "msg_hi" }])).toEqual(pending)
  })

  test("durable queue state replaces the optimistic sending placeholder", () => {
    const pending = [{ id: "msg_second", text: "and this" }]
    const optimistic = { id: "msg_second", metadata: { [OPTIMISTIC_METADATA_KEY]: true } }
    expect(unqueuedPending(pending, [optimistic])).toEqual(pending)
  })

  test("filters per row, not all-or-nothing", () => {
    const shown = { id: "a", text: "shown" }
    const hidden = { id: "b", text: "not yet" }
    expect(unqueuedPending([shown, hidden], [{ id: "a" }])).toEqual([hidden])
  })

  test("an absent or empty list is empty, never undefined", () => {
    expect(unqueuedPending(undefined, [])).toEqual([])
    expect(unqueuedPending([], [{ id: "a" }])).toEqual([])
  })
})

describe("a malformed assistant row is an event, not a crash", () => {
  const timeless = () => [{ id: "msg_a", type: "assistant", content: [] } as unknown as SessionMessage]

  test("activeAssistant treats a row with no `time` as still in flight", () => {
    const messages = timeless()
    expect(() => activeAssistant(messages)).not.toThrow()
    expect(activeAssistant(messages)?.id).toBe("msg_a")
  })

  test("a step that ends REPAIRS the missing time struct instead of throwing", () => {
    const messages = timeless()
    expect(() =>
      fold(messages, ev("session.next.step.ended", { assistantMessageID: "msg_a", timestamp: 4242 })),
    ).not.toThrow()
    const assistant = findAssistant(messages, "msg_a")!
    expect(assistant.time.completed).toBe(4242)
    expect(activeAssistant(messages)).toBeUndefined()
  })

  test("ordering survives a row with no `time`", () => {
    const messages = [
      { id: "msg_b", type: "assistant", content: [], time: { created: 2 } },
      { id: "msg_a", type: "assistant", content: [] },
    ] as unknown as SessionMessage[]
    expect(() => mergeNativeMessages(messages, [])).not.toThrow()
  })
})
describe("a sound a colleague played", () => {
  test("lands on its assistant message in order, so the turn can show a player for each", () => {
    const messages = fold(
      [assistantMsg("msg_a", 1)],
      ev("session.next.sounded", { timestamp: 2, sessionID: "ses_1", messageID: "msg_a", sound: { path: "C:/n/sounds/alarm.wav", name: "alarm.wav" }, autoplay: true }),
      ev("session.next.sounded", { timestamp: 3, sessionID: "ses_1", messageID: "msg_a", sound: { path: "C:/n/song.mp3", name: "song.mp3" }, autoplay: false }),
      ev("session.next.sounded", { timestamp: 4, sessionID: "ses_1", messageID: "msg_missing", sound: { path: "C:/n/x.mp3", name: "x.mp3" }, autoplay: true }),
    )
    const assistant = messages[0] as Extract<SessionMessage, { type: "assistant" }>
    expect(assistant.sounds).toEqual([
      { path: "C:/n/sounds/alarm.wav", name: "alarm.wav" },
      { path: "C:/n/song.mp3", name: "song.mp3" },
    ])
    expect(messages.length).toBe(1)
  })
})
