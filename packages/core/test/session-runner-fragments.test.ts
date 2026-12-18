import { describe, expect, test } from "bun:test"
import { Effect, Fiber, Stream } from "effect"
import { eq } from "drizzle-orm"
import { LLMError, TransportReason } from "@novaclaw/llm"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { EventTable } from "@novaclaw/core/event/sql"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionNotice } from "@novaclaw/core/session/notice"
import { SessionRunner } from "@novaclaw/core/session/runner"
import { HARNESS_SESSION, completeTurn, drive, makeLatch, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"
import { fragmentFixture, fragmentID, fragmentKinds, type FragmentKind } from "./fixture/fragments"


const providerUnavailable = () =>
  new LLMError({ module: "test", method: "stream", reason: new TransportReason({ message: "Provider unavailable" }) })

describe("SessionRunnerLLM — streamed fragments", () => {
  for (const kind of fragmentKinds) {
    test(`broadcasts provider ${kind} deltas without storing projection rewrites`, async () => {
      const chunks = Array.from({ length: 32 }, (_, index) => `${index},`)
      const fixture = fragmentFixture(kind, fragmentID(kind, "many"), chunks)
      const harness = makeRunnerHarness({ turns: [fixture.completeEvents, completeTurn("t2", "Done")] })
      const prompt = `Stream ${kind}`

      const { live, deltaRows, before, after } = await drive(
        harness,
        Effect.gen(function* () {
          const session = yield* SessionV2.Service
          yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: prompt }), resume: false })

          const events = yield* EventV2.Service
          const collected = yield* events
            .subscribe(fixture.delta)
            .pipe(Stream.take(32), Stream.runCollect, Effect.forkScoped)
          yield* Effect.yieldNow

          yield* resumeUntil(kind === "text" ? chunks[0]! : "Done")

          const { db } = yield* Database.Service
          const deltaRows = yield* db
            .select({ type: EventTable.type })
            .from(EventTable)
            .where(eq(EventTable.type, EventV2.versionedType(fixture.delta.type, 1)))
            .all()
            .pipe(Effect.orDie)
          const before = yield* session.context(HARNESS_SESSION)
          yield* harness.replayProjection(HARNESS_SESSION)
          const after = yield* session.context(HARNESS_SESSION)
          return { live: Array.from(yield* Fiber.join(collected)), deltaRows, before, after }
        }),
        `claim — ${kind} deltas broadcast without being stored`,
      )

      expect(live, "every delta reaches live subscribers").toHaveLength(32)
      expect(deltaRows, "and none of them is persisted").toHaveLength(0)
      const pair = (messages: readonly unknown[]) =>
        (messages as Array<{ type: string; text?: string }>).filter(
          (m) =>
            (m.type === "user" || m.type === "assistant") && !String(m.text ?? "").startsWith("[Automated NovaClaw"),
        )
      const nudged = (before as Array<{ type: string; id?: string }>).some(
        (message) => message.type === "synthetic" && SessionNotice.isFelt(message.id),
      )
      const expected = [
        { type: "user", text: prompt },
        fixture.expectedAssistant,
        ...(nudged ? [{ type: "assistant", finish: "stop" }] : []),
      ]
      expect(pair(before)).toMatchObject(expected)
      expect(pair(after), "the assembled fragment survives a replay from events alone").toMatchObject(expected)
    })

    test(`durably closes partial ${kind} when the provider stream fails`, async () => {
      const fixture = fragmentFixture(kind, fragmentID(kind, "partial"), ["Partial"])
      const failure = providerUnavailable()
      const harness = makeRunnerHarness({
        turns: [Stream.concat(Stream.fromIterable(fixture.partialEvents), Stream.fail(failure))],
      })
      const prompt = `Fail after ${kind}`

      const context = await drive(
        harness,
        Effect.gen(function* () {
          const session = yield* SessionV2.Service
          yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: prompt }), resume: false })
          expect(yield* session.resume(HARNESS_SESSION).pipe(Effect.flip)).toBe(failure)
          return yield* session.context(HARNESS_SESSION)
        }),
        `claim — partial ${kind} closed durably on stream failure`,
      )

      expect(context).toMatchObject([
        { type: "user", text: prompt },
        {
          type: "assistant",
          finish: "error",
          error: { type: "unknown", message: "Provider unavailable" },
          content: [fixture.expectedContent],
        },
      ])
    })

    test(`durably closes partial ${kind} when the provider stream is interrupted`, async () => {
      const fixture = fragmentFixture(kind, fragmentID(kind, "interrupted"), ["Partial"])
      const streamed = makeLatch()
      const harness = makeRunnerHarness({
        turns: [
          Stream.concat(
            Stream.fromIterable(fixture.partialEvents),
            Stream.fromEffect(Effect.sync(() => streamed.open())).pipe(Stream.flatMap(() => Stream.never)),
          ),
        ],
      })
      const prompt = `Interrupt after ${kind}`

      const context = await drive(
        harness,
        Effect.gen(function* () {
          const session = yield* SessionV2.Service
          yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: prompt }), resume: false })

          const runner = yield* SessionRunner.Service
          const fiber = yield* runner.run({ sessionID: HARNESS_SESSION, force: true }).pipe(Effect.forkChild)
          yield* Effect.promise(() => streamed.promise)
          yield* Fiber.interrupt(fiber)
          return yield* session.context(HARNESS_SESSION)
        }),
        `claim — partial ${kind} closed durably on interruption`,
      )

      expect(context).toMatchObject([
        { type: "user", text: prompt },
        {
          type: "assistant",
          finish: "error",
          error: { type: "unknown", message: "Provider turn interrupted" },
          content: [
            kind === "tool input"
              ? { type: "tool", id: fragmentID(kind, "interrupted"), state: { status: "error" } }
              : fixture.expectedContent,
          ],
        },
      ])
    })
  }
})
