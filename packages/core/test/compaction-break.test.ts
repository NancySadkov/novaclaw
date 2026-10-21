import { expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { ConfigCompaction } from "@novaclaw/core/config/compaction"
import { SessionEvent } from "@novaclaw/core/session/event"
import type { EventV2 } from "@novaclaw/core/event"
import type { SessionMessage } from "@novaclaw/core/session/message"
import type { SessionSchema } from "@novaclaw/core/session/schema"
import type { SessionScheduler } from "@novaclaw/core/session/scheduler"

const model = Model.make({
  id: "break-test",
  provider: "test",
  route: OpenAIChat.route.with({ limits: { context: 100_000, output: 32 } }),
})

const user = (text: string) => ({ type: "user", text }) as unknown as SessionMessage.Message
const assistant = (text: string) =>
  ({ type: "assistant", content: [{ type: "text", text }] }) as unknown as SessionMessage.Message
const LOOP = "grep -rn 0x387 GLOBALS.CPP"
const transcript = [
  user(`reconstruct sub_8E913 ${"detail ".repeat(80)}`),
  assistant(`reading the source ${"fact ".repeat(80)}`),
  ...Array.from({ length: 6 }, () => assistant(`Let me check the globals: ${LOOP} ${"same ".repeat(40)}`)),
]

type Summarizer = "answers" | "fails" | "hangs"

const run = async (summarizer: Summarizer, options: { breakLoop?: boolean; noFreeSlot?: boolean } = {}) => {
  const requests: LLMRequest[] = []
  const published: { type: string; data: Record<string, unknown>; metadata?: Record<string, unknown> }[] = []
  const scheduler = {
    admit: () => Effect.never,
    release: () => Effect.void,
    awaitRevocation: () => Effect.never,
  } as unknown as SessionScheduler.Interface
  const compactor = SessionCompaction.make({
    events: {
      publish: (definition: { type: string }, data: Record<string, unknown>, extra?: { metadata?: Record<string, unknown> }) =>
        Effect.sync(() => void published.push({ type: definition.type, data, metadata: extra?.metadata })),
    } as unknown as EventV2.Interface,
    llm: {
      stream: (request: LLMRequest) => {
        requests.push(request)
        if (summarizer === "hangs") return Stream.never
        if (summarizer === "fails") return Stream.fromIterable([LLMEvent.providerError({ message: "HTTP 429" })])
        return Stream.fromIterable([
          LLMEvent.textDelta({ id: "s", text: "## Goal\n- reconstruct sub_8E913; grep for 0x387 found nothing" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop", usage: { outputTokens: 12 } }),
        ])
      },
    },
    override: new ConfigCompaction.Info({ keep: new ConfigCompaction.Keep({ tokens: 8 }) }),
    prefixHash: () => Effect.succeed("0".repeat(64)),
    ...(options.noFreeSlot === true
      ? { scheduler, liveness: { stallTimeoutMs: 3_600_000, attemptTimeoutMs: 0, prefillTimeoutMs: 50 } }
      : {}),
  })
  const compacted = await Effect.runPromise(
    compactor.compactAfterOverflow(
      {
        sessionID: "ses_break" as unknown as SessionSchema.ID,
        entries: transcript.map((message, index) => ({ seq: index + 1, message })),
        model,
        request: LLM.request({ model, messages: [], tools: [] }),
        ...(options.noFreeSlot === true
          ? { seat: { sessionID: "ses_break", deviceKey: "d", sessionClass: "goal-oriented" as const } }
          : {}),
        ...(options.breakLoop === true ? { breakLoop: true } : {}),
      },
      "manual",
    ),
  )
  const ended = published.find((event) => event.type === SessionEvent.Compaction.Ended.type)!
  const prompt = requests[0]?.messages.flatMap((message) => message.content.map((part) => ("text" in part ? part.text : ""))).join("\n") ?? ""
  return { compacted, ended: ended.data as { text: string; recent: string }, metadata: ended.metadata ?? {}, prompt }
}

test("🔴 a Compacting Break folds everything: the loop is not kept as a verbatim tail", async () => {
  const fold = await run("answers")
  expect(fold.ended.recent).toContain(LOOP)
  const broken = await run("answers", { breakLoop: true })
  expect(broken.compacted).toBe(true)
  expect(broken.ended.recent).toBe("")
  expect(broken.ended.text).toContain("## Goal")
  expect(broken.prompt).toContain(SessionCompaction.BREAK_INSTRUCTION)
  expect(broken.metadata).toMatchObject({ "compaction.break": true, "compaction.summary.failure": null })
})

test("🔴 a Compacting Break whose summarizer fails still clears the loop, and leaves a note instead of nothing", async () => {
  const broken = await run("fails", { breakLoop: true })
  expect(broken.compacted).toBe(true)
  expect(broken.ended.recent).toBe("")
  expect(broken.ended.text).toContain("folded to break a loop")
  expect(broken.metadata).toMatchObject({ "compaction.break": true, "compaction.summary.failure": "provider-error" })
})

test("a normal fold whose summarizer fails says so, instead of passing as an empty summary", async () => {
  const fold = await run("fails")
  expect(fold.ended.text).toBe("")
  expect(fold.ended.recent).not.toBe("")
  expect(fold.metadata).toMatchObject({
    "compaction.mode": "deterministic",
    "compaction.break": false,
    "compaction.summary.failure": "provider-error",
  })
})

test("🔴 a compaction that finds no free slot within its bound folds deterministically and says why", async () => {
  const startedAt = Date.now()
  const fold = await run("hangs", { noFreeSlot: true })
  expect(Date.now() - startedAt).toBeLessThan(2_000)
  expect(fold.compacted).toBe(true)
  expect(fold.ended.recent).not.toBe("")
  expect(fold.metadata).toMatchObject({
    "compaction.mode": "deterministic",
    "compaction.summary.failure": "no-free-slot",
  })
})
