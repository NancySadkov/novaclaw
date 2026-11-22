import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import fs from "node:fs"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionEvent } from "@novaclaw/core/session/event"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionMessageTable } from "@novaclaw/core/session/sql"
import { HARNESS_SESSION, drive, makeLatch, makeRunnerHarness } from "./fixture/runner-harness"
import { stripComments } from "./lib/source-scan"
import { fragmentFixture } from "./fixture/fragments"

describe("SessionRunnerLLM — Compact Now", () => {
  test("a manual compact folds a seeded transcript instead of declining nothing-to-fold", async () => {
    const harness = makeRunnerHarness({
      turns: [fragmentFixture("text", "text-manual-summary", ["## Goal\n- Manual summary"]).completeEvents],
    })
    const started = makeLatch()
    const ended = makeLatch()
    let endedData: { reason?: string; text?: string } | undefined

    const { summaries, compactionMessages } = await drive(
      harness,
      Effect.gen(function* () {
        const { db } = yield* Database.Service
        const session = yield* SessionV2.Service
        const events = yield* EventV2.Service
        const store = yield* SessionStore.Service

        const filler = (label: string) => `${label} `.repeat(400)
        const rows = [
          {
            type: "user" as const,
            seq: 1,
            data: { type: "user", time: { created: 1 }, text: filler("first question") },
          },
          {
            type: "assistant" as const,
            seq: 2,
            data: {
              type: "assistant",
              time: { created: 2, completed: 2 },
              agent: "nova",
              model: { providerID: "harness", id: "harness-model", variant: "default" },
              content: [{ type: "text", id: "txt-2", text: filler("first answer") }],
            },
          },
          {
            type: "user" as const,
            seq: 3,
            data: { type: "user", time: { created: 3 }, text: filler("second question") },
          },
          {
            type: "assistant" as const,
            seq: 4,
            data: {
              type: "assistant",
              time: { created: 4, completed: 4 },
              agent: "nova",
              model: { providerID: "harness", id: "harness-model", variant: "default" },
              content: [{ type: "text", id: "txt-4", text: filler("second answer") }],
            },
          },
          {
            type: "user" as const,
            seq: 5,
            data: { type: "user", time: { created: 5 }, text: filler("third question") },
          },
          {
            type: "assistant" as const,
            seq: 6,
            data: {
              type: "assistant",
              time: { created: 6, completed: 6 },
              agent: "nova",
              model: { providerID: "harness", id: "harness-model", variant: "default" },
              content: [{ type: "text", id: "txt-6", text: filler("third answer") }],
            },
          },
        ]
        for (const row of rows)
          yield* db
            .insert(SessionMessageTable)
            .values({
              id: SessionMessage.ID.make(`msg_seed_${row.seq}`),
              session_id: HARNESS_SESSION,
              type: row.type,
              seq: row.seq,
              time_created: row.seq,
              time_updated: row.seq,
              data: row.data as never,
            })
            .run()
            .pipe(Effect.orDie)

        const unsubscribe = yield* events.listen((event) => {
          if (event.type === SessionEvent.Compaction.Started.type) started.open()
          if (event.type === SessionEvent.Compaction.Ended.type) {
            endedData = event.data as { reason?: string; text?: string }
            ended.open()
          }
          return Effect.void
        })
        yield* Effect.addFinalizer(() => unsubscribe)

        harness.controls.currentModel = harness.makeModel("compact", { context: 4_000, output: 50 })
        harness.requests.length = 0

        yield* session.compact({ sessionID: HARNESS_SESSION })
        yield* Effect.promise(() => started.promise)
        yield* Effect.promise(() => ended.promise)

        const context = yield* store.context(HARNESS_SESSION)
        return {
          summaries: [...harness.requests],
          compactionMessages: context.filter((message) => message.type === "compaction"),
        }
      }),
      "claim — Compact Now folds a seeded transcript",
    )

    expect(endedData?.reason).toBe("manual")
    expect(summaries.length, "the manual fold spends at least one summariser request").toBeGreaterThanOrEqual(1)
    expect(compactionMessages, "the fold must commit a compaction message, not decline").toHaveLength(1)
  })

  test("🔴 Compact Now interrupts the running generation, then RESUMES it after the fold", () => {
    const source = stripComments(fs.readFileSync(new URL("../src/session.ts", import.meta.url), "utf8"), "src/session.ts")
    expect(source).toContain("execution.resume(input.sessionID)")
    const request = source.indexOf("compactionRequests.request(input.sessionID)")
    expect(request).toBeGreaterThan(-1)
    expect(source).not.toContain('compactionRequests.request(input.sessionID, "break")')
    const interrupt = source.indexOf("execution.interrupt(input.sessionID)", request)
    expect(interrupt).toBeGreaterThan(request)
    const resume = source.indexOf("execution.resume(input.sessionID)", interrupt)
    expect(resume).toBeGreaterThan(interrupt)
  })
})
