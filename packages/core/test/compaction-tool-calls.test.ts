import { expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { ConfigCompaction } from "@novaclaw/core/config/compaction"
import { SessionEvent } from "@novaclaw/core/session/event"
import type { EventV2 } from "@novaclaw/core/event"
import type { SessionMessage } from "@novaclaw/core/session/message"
import type { SessionSchema } from "@novaclaw/core/session/schema"

const model = Model.make({
  id: "tool-call-compaction",
  provider: "test",
  route: OpenAIChat.route.with({ limits: { context: 100_000, output: 2_000 } }),
})

const tool = (id: string) => ({ id, type: "tool", name: "bash" })
const assistant = (...content: unknown[]) => ({ type: "assistant", content }) as unknown as SessionMessage.Message
const user = (text: string) => ({ type: "user", text }) as unknown as SessionMessage.Message
const compaction = { type: "compaction" } as unknown as SessionMessage.Message

test("tool calls are counted since the last compaction, and 0 never fires", () => {
  const before = [assistant(tool("a"), tool("b")), compaction]
  const after = [user("go"), assistant(tool("c")), assistant({ type: "text", text: "hm" }, tool("d"), tool("e"))]
  expect(SessionCompaction.toolCallsSinceCompaction([...before, ...after])).toBe(3)
  expect(SessionCompaction.dueByToolCalls([...before, ...after], 3)).toBe(true)
  expect(SessionCompaction.dueByToolCalls([...before, ...after], 4)).toBe(false)
  expect(SessionCompaction.dueByToolCalls([...before, ...after], 0)).toBe(false)
  expect(SessionCompaction.dueByToolCalls([...before, ...after, compaction], 1)).toBe(false)
})

test("the agent's own N and prompt override the global ones, and a blank prompt means the built-in one", () => {
  const global = new ConfigCompaction.Info({ everyToolCalls: 20, prompt: "Global: summarize." })
  expect(SessionCompaction.settings(undefined, global)).toMatchObject({ everyToolCalls: 20, prompt: "Global: summarize." })
  expect(SessionCompaction.settings(new ConfigCompaction.Info({ everyToolCalls: 5 }), global)).toMatchObject({
    everyToolCalls: 5,
    prompt: "Global: summarize.",
  })
  expect(SessionCompaction.settings(new ConfigCompaction.Info({ prompt: "  " }), global).prompt).toBe("Global: summarize.")
  expect(SessionCompaction.settings().prompt).toBe(SessionCompaction.DEFAULT_PROMPT)
  expect(SessionCompaction.DEFAULT_PROMPT.startsWith(SessionCompaction.SUMMARY_OPERATION)).toBe(true)
})

test("🔴 compaction by tool calls cuts nothing: the whole conversation is summarized in the free context and replaces it all", async () => {
  const requests: LLMRequest[] = []
  const published: { type: string; data: Record<string, unknown>; metadata?: Record<string, unknown> }[] = []
  const compactor = SessionCompaction.make({
    events: {
      publish: (definition: { type: string }, data: Record<string, unknown>, extra?: { metadata?: Record<string, unknown> }) =>
        Effect.sync(() => void published.push({ type: definition.type, data, metadata: extra?.metadata })),
    } as unknown as EventV2.Interface,
    llm: {
      stream: (request: LLMRequest) => {
        requests.push(request)
        return Stream.fromIterable([
          LLMEvent.textDelta({ id: "s", text: "## Goal\n- ship the parser" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop", usage: { outputTokens: 8 } }),
        ])
      },
    },
    override: new ConfigCompaction.Info({ prompt: "Write down only what the parser work still needs." }),
    prefixHash: () => Effect.succeed("0".repeat(64)),
  })
  const transcript = [
    user("Build the parser."),
    assistant({ type: "text", text: `first step ${"detail ".repeat(60)}` }),
    assistant({ type: "text", text: `LAST STEP ${"tail ".repeat(60)}` }),
  ]
  const messages = transcript.map((message) =>
    Message.user(message.type === "user" ? (message as { text: string }).text : JSON.stringify(message)),
  )
  const compacted = await Effect.runPromise(
    compactor.compactAfterOverflow(
      {
        sessionID: "ses_tools" as unknown as SessionSchema.ID,
        entries: transcript.map((message, index) => ({ seq: index + 1, message })),
        model,
        request: LLM.request({ model, messages, tools: [] }),
        replaceAll: true,
        recalls: (folded) =>
          Effect.succeed({ ...folded, summary: folded.summary.replace("ship the parser", "ship the parser (answered)") }),
      },
      "auto",
    ),
  )
  expect(compacted).toBe(true)
  const ended = published.find((event) => event.type === SessionEvent.Compaction.Ended.type)!
  expect((ended.data as { recent: string }).recent).toBe("")
  expect((ended.data as { text: string }).text, "viscerals in the summary are answered before it is committed").toContain(
    "ship the parser (answered)",
  )
  expect(ended.metadata).toMatchObject({
    "compaction.cause": "tool-calls",
    "compaction.append-only": true,
    "compaction.replace-all": true,
  })
  const sent = requests[0]!.messages
  const text = sent.flatMap((message) => message.content.map((part) => ("text" in part ? part.text : ""))).join("\n")
  expect(text).toContain("LAST STEP")
  expect(text).toContain("Write down only what the parser work still needs.")
  expect(text).not.toContain(SessionCompaction.SUMMARY_OPERATION)
})
