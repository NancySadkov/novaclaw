import { describe, expect, test } from "bun:test"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import type { EventV2 } from "@novaclaw/core/event"
import type { SessionMessage } from "@novaclaw/core/session/message"
import type { SessionSchema } from "@novaclaw/core/session/schema"
import { LLM, LLMEvent, Message, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { Effect, Stream } from "effect"

const model = Model.make({
  id: "shell-fold-test",
  provider: "test",
  route: OpenAIChat.route.with({ limits: { context: 100_000, output: 32 } }),
})

const user = (text: string): SessionMessage.Message => ({ type: "user", text }) as unknown as SessionMessage.Message
const assistant = (text: string): SessionMessage.Message =>
  ({ type: "assistant", content: [{ type: "text", text }] }) as unknown as SessionMessage.Message

const drive = async (input: {
  readonly summaryText: string
  readonly shells?: readonly { readonly id: string; readonly command: string }[]
  readonly depShells?: boolean
  readonly previousSummary?: string
}) => {
  const requests: LLMRequest[] = []
  const published: { readonly type: string; readonly data: Record<string, unknown> }[] = []
  const compactor = SessionCompaction.make({
    events: {
      publish: (definition: { type: string }, data: Record<string, unknown>) =>
        Effect.sync(() => {
          published.push({ type: definition.type, data })
        }),
    } as unknown as EventV2.Interface,
    llm: {
      stream: (request: LLMRequest) => {
        requests.push(request)
        return Stream.fromIterable([
          LLMEvent.textDelta({ id: "summary-1", text: input.summaryText }),
          LLMEvent.stepFinish({ index: 0, reason: "stop", usage: { outputTokens: 8 } }),
        ])
      },
    },
    override: undefined,
    prefixHash: () => Effect.succeed("0".repeat(64)),
    ...(input.depShells === true && input.shells !== undefined
      ? { runningShells: () => Effect.succeed(input.shells!) }
      : {}),
  })
  const previous =
    input.previousSummary === undefined
      ? []
      : [
          {
            seq: 0,
            message: {
              type: "compaction",
              summary: input.previousSummary,
              recent: "",
            } as unknown as SessionMessage.Message,
          },
        ]
  const compacted = await Effect.runPromise(
    compactor.compactAfterOverflow(
      {
        sessionID: "ses_shell_fold" as unknown as SessionSchema.ID,
        entries: [
          ...previous,
          { seq: 1, message: user("old question") },
          { seq: 2, message: assistant("old answer") },
          { seq: 3, message: user("new question") },
          { seq: 4, message: assistant("new answer") },
        ],
        model,
        request: LLM.request({ model, messages: [], tools: [] }),
        ...(input.depShells === true ? {} : input.shells === undefined ? {} : { runningShells: input.shells }),
      },
      "manual",
    ),
  )
  const ended = published.find((event) => event.type === "session.next.compaction.ended")?.data as
    | { readonly text?: string }
    | undefined
  const prompt = (request: LLMRequest) =>
    request.messages.flatMap((message) => message.content.map((part) => ("text" in part ? part.text : ""))).join("\n")
  return { compacted, requests, ended, prompt }
}

describe("runningShellsBlock", () => {
  test("empty when nothing runs, so a quiet fold carries no noise", async () => {
    expect(SessionCompaction.runningShellsBlock([])).toBe("")
  })

  test("lists job ids with their command lines under the officer's heading", async () => {
    expect(
      SessionCompaction.runningShellsBlock([
        { id: "job_a", command: "npm run build" },
        { id: "job_b", command: "tail -f logs/app.log" },
      ]),
    ).toBe("\n\nYou launched following commands:\n- job_a: npm run build\n- job_b: tail -f logs/app.log")
  })

  test("a wall of a command line is echoed bounded, not in full", async () => {
    const block = SessionCompaction.runningShellsBlock([{ id: "job_a", command: `run ${"x".repeat(500)}` }])
    expect(block).toContain("- job_a: run ")
    expect(block.length).toBeLessThan(300)
    expect(block).toContain("…")
  })
})

describe("withRunningShells", () => {
  test("an empty block leaves the summary byte-identical", async () => {
    expect(SessionCompaction.withRunningShells("## Goal\n- done", "")).toBe("## Goal\n- done")
  })

  test("a stale block from the previous fold is replaced, never stacked", async () => {
    const stale = "## Goal\n- done\n\nYou launched following commands:\n- job_old: dead build"
    const fresh = "\n\nYou launched following commands:\n- job_new: live build"
    const committed = SessionCompaction.withRunningShells(stale, fresh)
    expect(committed).toContain("job_new")
    expect(committed).not.toContain("job_old")
    expect(committed.match(/You launched following commands:/g)).toHaveLength(1)
  })
})

describe("the fold carries live shell commands", () => {
  const shells = [
    { id: "job_a", command: "npm run build" },
    { id: "job_b", command: "tail -f logs/app.log" },
  ]

  test("the summarizer is shown them and the committed summary keeps them", async () => {
    const run = await drive({ summaryText: "## Goal\n- done", shells })
    expect(run.compacted).toBe(true)
    expect(run.prompt(run.requests[0]!)).toContain("You launched following commands:")
    expect(run.prompt(run.requests[0]!)).toContain("- job_a: npm run build")
    expect(run.ended?.text).toContain("## Goal\n- done")
    expect(run.ended?.text).toContain("- job_b: tail -f logs/app.log")
  })

  test("a summary that never mentions them still commits them (and the deterministic fold too)", async () => {
    const run = await drive({ summaryText: "## Progress\n- nothing about shells", shells })
    expect(run.ended?.text).toContain("You launched following commands:")
  })

  test("a re-compact replaces the previous fold's stale block", async () => {
    const run = await drive({
      summaryText: "## Goal\n- done",
      shells: [{ id: "job_new", command: "live build" }],
      previousSummary: "## Goal\n- old\n\nYou launched following commands:\n- job_old: dead build",
    })
    expect(run.ended?.text).toContain("job_new")
    expect(run.ended?.text).not.toContain("job_old")
  })

  test("no jobs, no block — neither the prompt nor the committed text grows one", async () => {
    const run = await drive({ summaryText: "## Goal\n- done", shells: [] })
    expect(run.prompt(run.requests[0]!)).not.toContain("You launched following commands:")
    expect(run.ended?.text ?? "").not.toContain("You launched following commands:")
  })

  test("jobs read through the dependency seam reach the same committed text", async () => {
    const run = await drive({ summaryText: "## Goal\n- done", shells, depShells: true })
    expect(run.ended?.text).toContain("- job_a: npm run build")
  })
})

describe("compactIfNeeded reads the jobs once and prices the block into its trigger", () => {
  test("jobs passed for the estimate reach the fold without a second read", async () => {
    const reads: string[] = []
    const requests: LLMRequest[] = []
    const published: { readonly type: string; readonly data: Record<string, unknown> }[] = []
    const bigModel = Model.make({
      id: "shell-trigger-test",
      provider: "test",
      route: OpenAIChat.route.with({ limits: { context: 4_096, output: 512 } }),
    })
    const transcript = `filler ${"detail ".repeat(2000)}`
    const compactor = SessionCompaction.make({
      events: {
        publish: (definition: { type: string }, data: Record<string, unknown>) =>
          Effect.sync(() => {
            published.push({ type: definition.type, data })
          }),
      } as unknown as EventV2.Interface,
      llm: {
        stream: (request: LLMRequest) => {
          requests.push(request)
          return Stream.fromIterable([
            LLMEvent.textDelta({ id: "summary-1", text: "## Goal\n- done" }),
            LLMEvent.stepFinish({ index: 0, reason: "stop", usage: { outputTokens: 8 } }),
          ])
        },
      },
      override: undefined,
      prefixHash: () => Effect.succeed("0".repeat(64)),
      runningShells: (sessionID) =>
        Effect.sync(() => {
          reads.push(String(sessionID))
          return [{ id: "job_a", command: "npm run build" }]
        }),
    })
    const fired = await Effect.runPromise(
      compactor.compactIfNeeded({
        sessionID: "ses_shell_trigger" as unknown as SessionSchema.ID,
        entries: [
          { seq: 0, message: user(transcript) },
          { seq: 1, message: assistant(transcript) },
        ],
        model: bigModel,
        request: LLM.request({
          model: bigModel,
          messages: [Message.user(transcript), Message.assistant(transcript)],
          tools: [],
        }),
      }),
    )
    expect(fired).toBe(true)
    expect(reads).toEqual(["ses_shell_trigger"])
    const ended = published.find((event) => event.type === "session.next.compaction.ended")?.data as
      | { readonly text?: string }
      | undefined
    expect(ended?.text).toContain("- job_a: npm run build")
  })
})

describe("a stalled fold ends instead of holding the officer forever", () => {
  const model = Model.make({
    id: "stalled-fold",
    provider: "test",
    route: OpenAIChat.route.with({ limits: { context: 100_000, output: 512 } }),
  })

  test("a provider that never speaks folds nothing and reports the stall within its bound", async () => {
    const published: { readonly type: string }[] = []
    const compactor = SessionCompaction.make({
      events: {
        publish: (definition: { type: string }) =>
          Effect.sync(() => {
            published.push({ type: definition.type })
          }),
      } as unknown as EventV2.Interface,
      llm: { stream: () => Stream.never },
      override: undefined,
      prefixHash: () => Effect.succeed("0".repeat(64)),
      liveness: { stallTimeoutMs: 40, attemptTimeoutMs: 200, prefillTimeoutMs: 40 },
    })
    const compacted = await Effect.runPromise(
      compactor.compactAfterOverflow(
        {
          sessionID: "ses_stalled_fold" as unknown as SessionSchema.ID,
          entries: [
            { seq: 0, message: user(`old question ${"detail ".repeat(80)}`) },
            { seq: 1, message: assistant(`old answer ${"fact ".repeat(80)}`) },
            { seq: 2, message: user("new question") },
            { seq: 3, message: assistant("new answer") },
          ],
          model,
          request: LLM.request({ model, messages: [], tools: [] }),
        },
        "manual",
      ),
    )
    expect(compacted).toBe(false)
    expect(published.map((event) => event.type)).toContain("session.next.compaction.ended")
  })
})

