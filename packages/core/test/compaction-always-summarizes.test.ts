import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { DateTime, Duration, Effect, Fiber, Schema, Stream } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { asc, eq } from "drizzle-orm"
import { LLM, LLMEvent, Model, SystemPart, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { EventV2 } from "@novaclaw/core/event"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionEvent } from "@novaclaw/core/session/event"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionCompactionTable, SessionMessageTable, SessionTable } from "@novaclaw/core/session/sql"
import { testEffect } from "./lib/effect"

const CORE_SRC = path.join(import.meta.dir, "..", "src")
const read = (relative: string) => fs.readFileSync(path.join(CORE_SRC, relative), "utf8")
const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return walk(full)
    return entry.isFile() && entry.name.endsWith(".ts") ? [full] : []
  })

describe("a fold without a summary has no code left to run", () => {
  test("compaction.ts has no summary-less mode, switch or backoff", () => {
    const source = read("session/compaction.ts")
    for (const rubble of ["deterministic", "summaries-off", "retry-backoff", "summaryAllowed", "breakNote", "config.summarize"])
      expect(source, rubble).not.toContain(rubble)
    expect(source).toMatch(/\| \{ readonly text: Summary; readonly recent: string; readonly generatedChars: number \}/)
  })

  test("the packer cannot drop, elide or archive history", () => {
    const source = read("session/runner/context-pack.ts")
    for (const rubble of ["hard", "evict", "droppedMessages", "droppedContextFile", "elide", "historyCaps"])
      expect(source, rubble).not.toMatch(new RegExp(`\\b${rubble}`))
  })

  test("nothing imports the retired compaction backoff, and the module is gone", () => {
    expect(fs.existsSync(path.join(CORE_SRC, "session", "runner", "compaction-backoff.ts"))).toBe(false)
    const importers = walk(CORE_SRC).filter((file) => fs.readFileSync(file, "utf8").includes("compaction-backoff"))
    expect(importers.map((file) => path.relative(CORE_SRC, file))).toEqual([])
  })
})

const model = Model.make({
  id: "always-summarizes",
  provider: "test",
  route: OpenAIChat.route.with({ limits: { context: 32_768, output: 4_096 } }),
})

const run = async (input: {
  readonly answers: ReadonlyArray<string | undefined>
  readonly decide: "retry" | "stop"
}) => {
  const ended: Array<{ readonly text: string; readonly recent: string; readonly failure?: string }> = []
  const retries: SessionCompaction.SummaryRetry[] = []
  const requests: LLMRequest[] = []
  const compactor = SessionCompaction.make({
    events: {
      publish: (definition: { type: string }, data: any) =>
        Effect.sync(() => {
          if (definition.type === "session.next.compaction.ended") ended.push(data)
        }),
    } as never,
    llm: {
      stream: (request: LLMRequest) => {
        requests.push(request)
        const answer = input.answers[Math.min(requests.length, input.answers.length) - 1]
        return Stream.fromIterable<LLMEvent>(
          answer === undefined
            ? [LLMEvent.providerError({ message: "offline" })]
            : [LLMEvent.textDelta({ id: "s", text: answer }), LLMEvent.stepFinish({ index: 0, reason: "stop" })],
        )
      },
    },
    prefixHash: () => Effect.succeed("0".repeat(64)),
  })
  const cycle = compactor.compactAfterOverflow({
    sessionID: "ses_always" as never,
    model,
    request: LLM.request({ model, system: [SystemPart.make("rules")], messages: [], tools: [] }),
    entries: [
      { seq: 1, message: { type: "user", text: "older work ".repeat(3_000) } },
      { seq: 2, message: { type: "user", text: "NEWEST" } },
    ] as never,
    onSummaryFailure: (retry) =>
      Effect.sync(() => {
        retries.push(retry)
        return input.decide
      }),
  })
  const compacted = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(cycle)
      for (let tick = 0; tick < 40 && fiber.pollUnsafe() === undefined; tick += 1) {
        yield* Effect.yieldNow
        yield* TestClock.adjust(Duration.minutes(31))
      }
      return yield* Fiber.join(fiber)
    }).pipe(Effect.provide(TestClock.layer())),
  )
  return { compacted, ended, retries, requests }
}

describe("compaction either writes a summary or commits nothing", () => {
  test("an empty answer, then an outage, then a summary: exactly one fold, carrying the summary", async () => {
    const result = await run({ answers: ["", undefined, "## Goal\n- continue"], decide: "retry" })
    expect(result.compacted).toBe(true)
    expect(result.retries.map((retry) => retry.failure)).toEqual(["empty-answer", "provider-error"])
    expect(result.retries.map((retry) => retry.retryInMs)).toEqual([5_000, 10_000])
    expect(result.requests).toHaveLength(3)
    expect(result.ended).toHaveLength(1)
    expect(result.ended[0]!.failure).toBeUndefined()
    expect(result.ended[0]!.text).toContain("## Goal")
  })

  test("a handler that stops: the only terminal event is a failure with no text", async () => {
    const result = await run({ answers: [undefined], decide: "stop" })
    expect(result.compacted).toBe(false)
    expect(result.ended).toEqual([expect.objectContaining({ text: "", recent: "", failure: "provider-error" })])
  })

  test("the retry wait doubles from five seconds and stops growing at thirty minutes", () => {
    expect([0, 1, 2, 3].map(SessionCompaction.summaryRetryDelayMs)).toEqual([5_000, 10_000, 20_000, 40_000])
    expect(SessionCompaction.summaryRetryDelayMs(100)).toBe(30 * 60 * 1_000)
  })

  test("blank text is not a summary", () => {
    expect(SessionCompaction.asSummary("  \n ")).toBeUndefined()
    expect(SessionCompaction.asSummary("kept")).toBe("kept" as never)
  })
})

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node, SessionProjector.node])))
const sessionID = SessionV2.ID.make("ses_always_summarizes")

describe("the projector stores no checkpoint without a summary", () => {
  it.effect("an Ended event with empty text and no failure inserts no compaction row and marks the fold failed", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* db
        .insert(SessionTable)
        .values({ id: sessionID, slug: "always", directory: "/project", title: "always", version: "test" })
        .run()
        .pipe(Effect.orDie)
      const events = yield* EventV2.Service
      const messageID = SessionMessage.ID.create()
      yield* events.publish(SessionEvent.Compaction.Started, {
        sessionID,
        messageID,
        timestamp: DateTime.makeUnsafe(0),
        reason: "auto",
      })
      yield* events.publish(SessionEvent.Compaction.Ended, {
        sessionID,
        messageID,
        timestamp: DateTime.makeUnsafe(1),
        reason: "auto",
        text: "",
        recent: "only the tail",
        prefixSeq: 0,
        prefixHash: "0".repeat(64),
      })
      expect(yield* db.select().from(SessionCompactionTable).all().pipe(Effect.orDie)).toEqual([])
      const rows = yield* db
        .select()
        .from(SessionMessageTable)
        .where(eq(SessionMessageTable.session_id, sessionID))
        .orderBy(asc(SessionMessageTable.seq))
        .all()
        .pipe(Effect.orDie)
      const messages = rows.map((row) =>
        Schema.decodeUnknownSync(SessionMessage.Message)({ ...row.data, id: row.id, type: row.type }),
      )
      expect(messages.map((message) => message.type)).toEqual(["compaction-status"])
      expect(messages[0]).toMatchObject({ status: "failed", failure: "empty-summary" })
    }),
  )
})
