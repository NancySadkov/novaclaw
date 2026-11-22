import { describe, expect, test } from "bun:test"
import type { NovaclawClient, SessionMessage, V2Event } from "@novaclaw/sdk/v2/client"
import { createNativeMessageStore } from "./message-v2-store"
import { getSessionContext } from "@/components/session/session-context-metrics"
import { isOptimistic, OPTIMISTIC_METADATA_KEY } from "@novaclaw/session-ui/v2/message-fold"
import { OPEN_TAB_LIMIT } from "@/context/tab-retention"

function ev(type: string, data: Record<string, unknown>): V2Event {
  return { id: `evt_${type}`, type, data } as unknown as V2Event
}
function clientReturning(messages: SessionMessage[]): NovaclawClient {
  return {
    v2: {
      session: {
        async messages() {
          return { data: { data: messages } }
        },
      },
    },
  } as unknown as NovaclawClient
}
const noClient = clientReturning([])
const MODEL = { providerID: "spark", id: "qwen3.6-35b" }
const prompted = (sessionID: string, messageID: string, text = "hi") =>
  ev("session.next.prompted", { timestamp: 1, sessionID, messageID, prompt: { text, files: [], agents: [] } })
const stepStarted = (sessionID: string, assistantMessageID: string, ts = 2) =>
  ev("session.next.step.started", { timestamp: ts, sessionID, assistantMessageID, agent: "build", model: MODEL })
const openTranscript = (store: ReturnType<typeof createNativeMessageStore>, sessionID: string) => {
  const messageID = `open-${sessionID}`
  store.optimistic(sessionID, {
    id: messageID,
    type: "user",
    text: "",
    time: { created: Date.now() },
    metadata: { [OPTIMISTIC_METADATA_KEY]: true },
  } as unknown as SessionMessage)
  store.forget(sessionID, messageID)
}

describe("createNativeMessageStore", () => {
  test("apply folds a session.next.* sequence for an opened transcript", async () => {
    const store = createNativeMessageStore(noClient)
    await store.load("s")
    store.apply(prompted("s", "msg_u"))
    store.apply(stepStarted("s", "msg_a"))
    store.apply(
      ev("session.next.text.started", { timestamp: 3, sessionID: "s", assistantMessageID: "msg_a", textID: "t1" }),
    )
    store.apply(
      ev("session.next.text.delta", {
        timestamp: 4,
        sessionID: "s",
        assistantMessageID: "msg_a",
        textID: "t1",
        delta: "hey",
      }),
    )

    const messages = store.messages("s")!
    expect(messages.map((m) => m.id)).toEqual(["msg_u", "msg_a"])
    const a = messages[1]!
    if (a.type === "assistant" && a.content[0]?.type === "text") expect(a.content[0].text).toBe("hey")
  })

  test("apply routes by sessionID and ignores non-session.next events", async () => {
    const store = createNativeMessageStore(noClient)
    await store.load("s1")
    await store.load("s2")
    store.apply(prompted("s1", "m1", "a"))
    store.apply(prompted("s2", "m2", "b"))
    store.apply(ev("session.status", { sessionID: "s1", status: { type: "idle" } }))
    expect(store.messages("s1")!.map((m) => m.id)).toEqual(["m1"])
    expect(store.messages("s2")!.map((m) => m.id)).toEqual(["m2"])
  })

  test("unopened sessions never allocate transcript cache from the global event stream", () => {
    const store = createNativeMessageStore(noClient)
    store.apply(prompted("background-session", "msg_u"))
    expect(store.messages("background-session")).toBeUndefined()
  })

  test("reconnect reads at most the six most recently opened transcripts", async () => {
    const reads: string[] = []
    const client = {
      v2: {
        session: {
          async messages({ sessionID }: { sessionID: string }) {
            reads.push(sessionID)
            return { data: { data: [] } }
          },
        },
      },
    } as unknown as NovaclawClient
    const store = createNativeMessageStore(client)
    const sessions = Array.from({ length: OPEN_TAB_LIMIT + 1 }, (_, index) => `session-${index}`)
    for (const sessionID of sessions) await store.load(sessionID)

    reads.length = 0
    store.apply(prompted("background-session", "msg_u"))
    await store.reconcileAll()

    expect(store.messages(sessions[0]!)).toBeUndefined()
    expect(store.messages("background-session")).toBeUndefined()
    expect(reads).toEqual(sessions.slice(1))
  })

  test("🔴 a finished fold reloads the transcript, because the fold event carries no post-fold size", async () => {
    const reads: string[] = []
    let page = [
      { id: "msg_1", type: "user", text: "hi", time: { created: 1 } },
      {
        id: "msg_2",
        type: "assistant",
        model: MODEL,
        content: [],
        cost: 0,
        tokens: { input: 9_000, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 2, completed: 3 },
      },
    ] as SessionMessage[]
    const client = {
      v2: {
        session: {
          async messages({ sessionID }: { sessionID: string }) {
            reads.push(sessionID)
            return { data: { data: page } }
          },
        },
      },
    } as unknown as NovaclawClient
    const store = createNativeMessageStore(client)
    await store.load("s")
    reads.length = 0
    page = [
      ...page,
      {
        id: "msg_c",
        type: "compaction",
        reason: "auto",
        summary: "older work",
        recent: "",
        metadata: { "compaction.after.tokens": 4_000, "compaction.window": 262_144 },
        time: { created: 4, completed: 5 },
      },
    ] as SessionMessage[]

    store.apply(
      ev("session.next.compaction.started", { timestamp: 4, sessionID: "s", messageID: "msg_c", reason: "auto" }),
    )
    store.apply(
      ev("session.next.compaction.ended", {
        timestamp: 5,
        sessionID: "s",
        messageID: "msg_c",
        reason: "auto",
        text: "older work",
        recent: "",
        prefixSeq: 1,
        prefixHash: "hash",
      }),
    )
    await Bun.sleep(0)

    expect(reads, "the fold's own size only exists in the persisted message, so the store must read it back")
      .toEqual(["s"])
    expect(
      store.messages("s")!.find((message) => message.id === "msg_c"),
      "and the row the ring reads now knows how small the rewritten context is",
    ).toMatchObject({ type: "compaction", metadata: { "compaction.after.tokens": 4_000 } })
  })

  test("🔴 a page that arrives newest-first lands in transcript order, so the ring reads the newest receipt", async () => {
    const newest = {
      id: "msg_3",
      type: "assistant",
      model: MODEL,
      content: [],
      cost: 0,
      tokens: { input: 30_000, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      context: { window: 100_000, estimatedTokens: 30_000, findings: [] },
      time: { created: 3, completed: 4 },
    }
    const older = {
      id: "msg_2",
      type: "assistant",
      model: MODEL,
      content: [],
      cost: 0,
      tokens: { input: 90_000, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      context: { window: 100_000, estimatedTokens: 90_000, findings: [] },
      time: { created: 2, completed: 3 },
    }
    const page = [newest, older, { id: "msg_1", type: "user", text: "go", time: { created: 1 } }] as SessionMessage[]
    const store = createNativeMessageStore(clientReturning(page))
    await store.load("s")

    expect(store.messages("s")!.map((message) => message.id), "oldest first, whichever way the page came").toEqual([
      "msg_1",
      "msg_2",
      "msg_3",
    ])
    expect(
      getSessionContext(store.messages("s"), [], () => undefined)?.usage,
      "the ring reports the newest receipt (30%), never the oldest in the page (90%)",
    ).toBe(30)
  })

  test("load bootstraps from the native fetch, then live apply extends it", async () => {
    const fetched = [{ id: "msg_1", type: "user", text: "hi", time: { created: 1 } }] as SessionMessage[]
    const store = createNativeMessageStore(clientReturning(fetched))
    await store.load("s")
    expect(store.messages("s")!.map((m) => m.id)).toEqual(["msg_1"])
    store.apply(stepStarted("s", "msg_a"))
    expect(store.messages("s")!.map((m) => m.id)).toEqual(["msg_1", "msg_a"])
  })

  test("evict drops a session's messages", async () => {
    const store = createNativeMessageStore(noClient)
    await store.load("s")
    store.apply(prompted("s", "m1"))
    store.evict("s")
    expect(store.messages("s")).toBeUndefined()
  })

  test("🔴 a deleted chat's transcript leaves the store on the event, with no caller in between", async () => {
    const store = createNativeMessageStore(noClient)
    await store.load("s")
    await store.load("kept")
    store.apply(prompted("s", "m1"))
    store.apply(prompted("kept", "m2"))
    store.apply(ev("session.deleted", { info: { id: "s" } }))
    expect(store.messages("s")).toBeUndefined()
    expect(store.messages("kept")!.map((m) => m.id)).toEqual(["m2"])
  })

  test("archiving drops it too; an ordinary update does not", async () => {
    const store = createNativeMessageStore(noClient)
    await store.load("s")
    store.apply(prompted("s", "m1"))
    store.apply(ev("session.updated", { info: { id: "s", time: { created: 1 } } }))
    expect(store.messages("s")!.map((m) => m.id)).toEqual(["m1"])
    store.apply(ev("session.updated", { info: { id: "s", time: { created: 1, archived: 2 } } }))
    expect(store.messages("s")).toBeUndefined()
  })
})

describe("optimistic user messages", () => {
  const optimisticUser = (id: string, text: string, created = Date.now()): SessionMessage =>
    ({
      id,
      type: "user",
      text,
      time: { created },
      metadata: { [OPTIMISTIC_METADATA_KEY]: true },
    }) as unknown as SessionMessage

  test("a sent prompt is on screen before the server has echoed anything", () => {
    const store = createNativeMessageStore(noClient)
    store.optimistic("s", optimisticUser("msg_u", "deploy the thing"))
    expect(store.messages("s")?.map((m) => m.id)).toEqual(["msg_u"])
    expect(store.messages("s")?.[0]).toMatchObject({ type: "user", text: "deploy the thing" })
  })

  test("the server's echo lands on the SAME row instead of beside it", () => {
    const store = createNativeMessageStore(noClient)
    store.optimistic("s", optimisticUser("msg_u", "deploy the thing"))
    store.apply(prompted("s", "msg_u", "deploy the thing"))
    expect(store.messages("s")?.length).toBe(1)
  })

  test("a failed send takes the row back", () => {
    const store = createNativeMessageStore(noClient)
    store.optimistic("s", optimisticUser("msg_u", "deploy the thing"))
    store.forget("s", "msg_u")
    expect(store.messages("s")).toEqual([])
  })

  test("a durable cancellation event takes back the optimistic row", () => {
    const store = createNativeMessageStore(noClient)
    store.optimistic("s", optimisticUser("msg_u", "deploy the thing"))
    store.apply(ev("session.next.prompt.cancelled", { sessionID: "s", messageID: "msg_u", timestamp: 1 }))
    expect(store.messages("s")).toEqual([])
  })

  test("forgetting an id that is not there, or a session that is not there, is a no-op", () => {
    const store = createNativeMessageStore(noClient)
    store.forget("never-seen", "msg_u")
    store.optimistic("s", optimisticUser("msg_u", "one"))
    store.forget("s", "msg_other")
    expect(store.messages("s")?.map((m) => m.id)).toEqual(["msg_u"])
  })

  test("forget never removes a canonical message when cancellation loses promotion", () => {
    const store = createNativeMessageStore(noClient)
    openTranscript(store, "s")
    store.apply(prompted("s", "msg_u", "the model has this"))
    store.forget("s", "msg_u")
    expect(store.messages("s")?.map((m) => m.id)).toEqual(["msg_u"])
  })

  test("🔴 the row SURVIVES an authoritative reconcile — this is the constraint that fails silently", async () => {
    const store = createNativeMessageStore(clientReturning([]))
    store.optimistic("s", optimisticUser("msg_u", "deploy the thing", Date.now() + 60_000))
    await store.load("s")
    expect(
      store.messages("s")?.map((m) => m.id),
      "an in-flight prompt must survive a reconcile",
    ).toEqual(["msg_u"])
  })
})

describe("the optimistic row settles when the server confirms it", () => {
  const optimisticUser = (id: string, text: string): SessionMessage =>
    ({
      id,
      type: "user",
      text,
      time: { created: Date.now() },
      metadata: { novaclawOptimistic: true },
    }) as unknown as SessionMessage

  test("the echo REPLACES the pending row rather than being ignored by it", () => {
    const store = createNativeMessageStore(noClient)
    store.optimistic("s", optimisticUser("msg_u", "deploy the thing"))
    expect(store.messages("s")?.[0]).toMatchObject({ metadata: { novaclawOptimistic: true } })

    store.apply(prompted("s", "msg_u", "deploy the thing"))

    const rows = store.messages("s") ?? []
    expect(rows.length, "still exactly one row").toBe(1)
    expect(isOptimistic(rows[0]), "the pending mark must be gone once the server has it").toBe(false)
  })

  test("an echo for a message we never showed optimistically is folded normally", () => {
    const store = createNativeMessageStore(noClient)
    openTranscript(store, "s")
    store.apply(prompted("s", "msg_elsewhere", "from my phone"))
    expect(store.messages("s")?.map((m) => m.id)).toEqual(["msg_elsewhere"])
  })

  test("a NON-optimistic row with the same id is left alone", () => {
    const store = createNativeMessageStore(noClient)
    openTranscript(store, "s")
    store.apply(prompted("s", "msg_u", "first"))
    store.apply(prompted("s", "msg_u", "second"))
    expect(store.messages("s")?.length).toBe(1)
    expect(store.messages("s")?.[0]).toMatchObject({ text: "first" })
  })
})

describe("recovering a transcript after the stream dropped", () => {
  const message = (id: string, text: string): SessionMessage =>
    ({ id, type: "user", text, time: { created: 1 } }) as unknown as SessionMessage

  test("a response without a transcript cannot clear either recovery barrier", async () => {
    let answer: unknown = undefined
    const client = {
      v2: { session: { messages: async () => ({ data: answer }) } },
    } as unknown as NovaclawClient
    const store = createNativeMessageStore(client)
    openTranscript(store, "s")
    store.apply(prompted("s", "msg_kept", "Keep this visible"))
    store.apply(
      ev("session.next.step.ended", {
        timestamp: 5,
        sessionID: "s",
        assistantMessageID: "msg_answer",
        finish: "stop",
        cost: 0,
        tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(store.reconciling("s")).toBe(true)
    await expect(store.reconcileAll()).rejects.toThrow("transcript reconciliation failed")
    expect(store.messages("s")?.some((row) => row.id === "msg_kept")).toBe(true)
    expect(store.reconciling("s")).toBe(true)

    answer = { data: [message("msg_recovered", "The complete answer")] }
    await store.reconcileAll()
    expect(store.reconciling("s")).toBe(false)
    expect(store.messages("s")?.some((row) => row.id === "msg_recovered")).toBe(true)
  })

  test("a chat deleted during an outage cannot keep every other chat disconnected", async () => {
    const reads: string[] = []
    const client = {
      v2: {
        session: {
          messages: async ({ sessionID }: { sessionID: string }) => {
            reads.push(sessionID)
            if (sessionID === "deleted")
              throw new Error("Session was deleted", {
                cause: {
                  status: 404,
                  body: { _tag: "SessionNotFoundError", sessionID, message: "Session was deleted" },
                },
              })
            return { data: { data: [message("msg_recovered", "still here")] } }
          },
        },
      },
    } as unknown as NovaclawClient
    const store = createNativeMessageStore(client)
    openTranscript(store, "deleted")
    openTranscript(store, "kept")
    store.apply(prompted("deleted", "msg_old"))
    store.apply(prompted("kept", "msg_kept"))

    await store.reconcileAll()
    expect(store.messages("deleted")).toBeUndefined()
    expect(store.messages("kept")?.some((row) => row.id === "msg_recovered")).toBe(true)

    reads.length = 0
    await store.reconcileAll()
    expect(reads).toEqual(["kept"])
  })

  function growingClient(pages: SessionMessage[][]): { client: NovaclawClient; calls: () => number } {
    let call = 0
    const client = {
      v2: {
        session: {
          async messages() {
            const page = pages[Math.min(call, pages.length - 1)]!
            call += 1
            return { data: { data: page } }
          },
        },
      },
    } as unknown as NovaclawClient
    return { client, calls: () => call }
  }

  test("🔴 reconcileAll picks up what arrived while the client was disconnected", async () => {
    const before = [message("msg_1", "hello")]
    const after = [...before, message("msg_2", "MISSED-WHILE-DISCONNECTED-ONE"), message("msg_3", "and-two")]
    const { client } = growingClient([before, after])
    const store = createNativeMessageStore(client)

    await store.load("s")
    expect(store.messages("s")!.map((m) => m.id)).toEqual(["msg_1"])

    await store.reconcileAll()

    expect(store.messages("s")!.map((m) => m.id)).toEqual(["msg_1", "msg_2", "msg_3"])
  })

  test("step.ended is a reconciliation barrier when all reply deltas were missed", async () => {
    const complete = {
      id: "msg_answer",
      type: "assistant",
      agent: "build",
      model: MODEL,
      content: [{ type: "text", id: "text_1", text: "The durable answer." }],
      time: { created: 2, completed: 5 },
      finish: "stop",
    } as unknown as SessionMessage
    let release: ((value: unknown) => void) | undefined
    const client = {
      v2: {
        session: {
          messages() {
            return new Promise((resolve) => (release = resolve))
          },
        },
      },
    } as unknown as NovaclawClient
    const store = createNativeMessageStore(client)
    openTranscript(store, "s")

    store.apply(
      ev("session.next.step.ended", {
        timestamp: 5,
        sessionID: "s",
        assistantMessageID: "msg_answer",
        finish: "stop",
        cost: 0,
        tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      }),
    )
    expect(store.reconciling("s")).toBe(true)

    release?.({ data: { data: [complete] } })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(store.reconciling("s")).toBe(false)
    expect(store.messages("s")?.[0]).toMatchObject({ id: "msg_answer", type: "assistant", finish: "stop" })
  })

  test("a failed terminal reload keeps the barrier raised until reconnect succeeds", async () => {
    let call = 0
    const client = {
      v2: {
        session: {
          async messages() {
            call += 1
            if (call === 1) throw new Error("offline during terminal reconcile")
            return { data: { data: [message("msg_answer", "recovered answer")] } }
          },
        },
      },
    } as unknown as NovaclawClient
    const store = createNativeMessageStore(client)
    openTranscript(store, "s")

    store.apply(
      ev("session.next.step.ended", {
        timestamp: 5,
        sessionID: "s",
        assistantMessageID: "msg_answer",
        finish: "stop",
        cost: 0,
        tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.reconciling("s")).toBe(true)

    await store.reconcileAll()
    expect(store.reconciling("s")).toBe(false)
    expect(store.messages("s")?.[0]).toMatchObject({ id: "msg_answer", text: "recovered answer" })
  })

  test("reconnect retries a transcript whose first load failed before it created a store row", async () => {
    let call = 0
    const client = {
      v2: {
        session: {
          async messages() {
            call += 1
            if (call === 1) throw new Error("offline at mount")
            return { data: { data: [message("msg_recovered", "caught up")] } }
          },
        },
      },
    } as unknown as NovaclawClient
    const store = createNativeMessageStore(client)

    await expect(store.load("s")).rejects.toThrow("offline at mount")
    expect(store.messages("s")).toBeUndefined()
    await store.reconcileAll()

    expect(store.messages("s")?.map((item) => item.id)).toEqual(["msg_recovered"])
  })

  test("it re-reads every chat the client is holding, not just one", async () => {
    const { client } = growingClient([[message("msg_x", "seed")]])
    const store = createNativeMessageStore(client)
    openTranscript(store, "s1")
    openTranscript(store, "s2")
    store.apply(prompted("s1", "msg_a"))
    store.apply(prompted("s2", "msg_b"))

    await store.reconcileAll()

    expect(store.messages("s1")!.some((m) => m.id === "msg_x")).toBe(true)
    expect(store.messages("s2")!.some((m) => m.id === "msg_x")).toBe(true)
  })

  test("a chat that cannot be re-read recovers the others but keeps the barrier closed", async () => {
    let call = 0
    const client = {
      v2: {
        session: {
          async messages() {
            call += 1
            if (call === 1) throw new Error("network is still flapping")
            return { data: { data: [message("msg_ok", "recovered")] } }
          },
        },
      },
    } as unknown as NovaclawClient
    const store = createNativeMessageStore(client)
    openTranscript(store, "s1")
    openTranscript(store, "s2")
    store.apply(prompted("s1", "msg_a"))
    store.apply(prompted("s2", "msg_b"))

    await expect(store.reconcileAll()).rejects.toThrow("transcript reconciliation failed")

    const recovered = ["s1", "s2"].filter((id) => store.messages(id)!.some((m) => m.id === "msg_ok"))
    expect(recovered.length).toBe(1)
  })

  test("an older full load cannot commit after a newer full load", async () => {
    const incomplete = {
      id: "msg_a",
      type: "assistant",
      content: [{ type: "text", text: "partial" }],
      time: { created: 1 },
    } as unknown as SessionMessage
    const complete = {
      id: "msg_a",
      type: "assistant",
      content: [{ type: "text", text: "final" }],
      time: { created: 1, completed: 2 },
    } as unknown as SessionMessage
    let call = 0
    const barriers: Array<{ resolve: (value: unknown) => void }> = []
    const client = {
      v2: {
        session: {
          messages() {
            call += 1
            return new Promise((resolve) => barriers.push({ resolve }))
          },
        },
      },
    } as unknown as NovaclawClient
    const store = createNativeMessageStore(client)

    const older = store.load("s")
    const newer = store.load("s")
    expect(call).toBe(2)
    barriers[1]!.resolve({ data: { data: [complete] } })
    await newer
    barriers[0]!.resolve({ data: { data: [incomplete] } })
    await older

    const row = store.messages("s")?.[0]
    expect(row?.type).toBe("assistant")
    if (row?.type === "assistant") {
      expect(row.time?.completed).toBe(2)
      if (row.content[0]?.type === "text") expect(row.content[0].text).toBe("final")
    }
  })

  test("a superseded recovery waits for the newest transcript before releasing either barrier", async () => {
    const pending: Array<(value: unknown) => void> = []
    const client = {
      v2: { session: { messages: () => new Promise((resolve) => pending.push(resolve)) } },
    } as unknown as NovaclawClient
    const store = createNativeMessageStore(client)
    openTranscript(store, "s")
    store.apply(prompted("s", "msg_before"))
    store.apply(
      ev("session.next.step.ended", {
        timestamp: 5,
        sessionID: "s",
        assistantMessageID: "msg_answer",
        finish: "stop",
        cost: 0,
        tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      }),
    )
    let recovered = false
    const recovery = store.reconcileAll().then(() => {
      recovered = true
    })
    const newer = store.load("s")
    pending[1]!({ data: { data: [message("msg_stale", "stale")] } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const premature = { recovered, terminalBarrier: store.reconciling("s") }

    pending[0]!({ data: { data: [] } })
    pending[2]!({ data: { data: [message("msg_answer", "complete")] } })
    await Promise.all([recovery, newer])

    expect(premature).toEqual({ recovered: false, terminalBarrier: true })
    expect(store.reconciling("s")).toBe(false)
    expect(store.messages("s")?.some((row) => row.id === "msg_answer")).toBe(true)
    expect(store.messages("s")?.some((row) => row.id === "msg_stale")).toBe(false)
  })

  test("a superseding load's failure cannot be concealed by an earlier successful response", async () => {
    const pending: Array<{ resolve: (value: unknown) => void; reject: (error: unknown) => void }> = []
    const client = {
      v2: { session: { messages: () => new Promise((resolve, reject) => pending.push({ resolve, reject })) } },
    } as unknown as NovaclawClient
    const store = createNativeMessageStore(client)
    openTranscript(store, "s")
    store.apply(prompted("s", "msg_before"))
    const recovery = store.reconcileAll().then(
      () => "recovered",
      () => "failed",
    )
    const newer = store.load("s").catch(() => {})
    pending[0]!.resolve({ data: { data: [] } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    pending[1]!.reject(new Error("newer read failed"))
    await newer

    expect(await recovery).toBe("failed")
    expect(store.messages("s")?.some((row) => row.id === "msg_before")).toBe(true)
  })

  test("cancelling a superseded recovery releases its wait without cancelling the newer mount", async () => {
    const pending: Array<{ resolve: (value: unknown) => void; signal: AbortSignal }> = []
    const client = {
      v2: {
        session: {
          messages: (_input: unknown, options: { signal: AbortSignal }) =>
            new Promise((resolve) => pending.push({ resolve, signal: options.signal })),
        },
      },
    } as unknown as NovaclawClient
    const store = createNativeMessageStore(client)
    openTranscript(store, "s")
    store.apply(prompted("s", "msg_before"))
    const controller = new AbortController()
    const recovery = store.reconcileAll(controller.signal).then(
      () => "recovered",
      () => "cancelled",
    )
    const newer = store.load("s")
    pending[0]!.resolve({ data: { data: [] } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()
    const result = await recovery
    const newerAborted = pending[1]!.signal.aborted
    pending[1]!.resolve({ data: { data: [message("msg_answer", "complete")] } })
    await newer

    expect(result).toBe("cancelled")
    expect(newerAborted).toBe(false)
    expect(store.messages("s")?.some((row) => row.id === "msg_answer")).toBe(true)
  })
})
