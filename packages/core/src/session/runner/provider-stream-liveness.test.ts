import { describe, expect } from "bun:test"
import { LLMError } from "@novaclaw/llm"
import { Cause, Deferred, Duration, Effect, Exit, Fiber, Option, Semaphore, Stream } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { it } from "../../../test/lib/effect"
import { isBrokenResponse } from "./provider-retry"
import { LLM, LLMEvent, Message, Model, Usage, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-chat"
import { ProviderDispatch } from "./provider-dispatch"
import { generatedChars, outputCapChars, pulse, runForEach, type Pulse } from "./provider-stream-liveness"
import { StallLabel } from "../../util/stall-label"

describe("provider stream liveness", () => {
  it.effect("a worker reading a long silent provider stream counts as waiting, never as wedged", () =>
    Effect.gen(function* () {
      const during: boolean[] = []
      const source = Stream.concat(
        Stream.fromEffect(Effect.sleep(Duration.seconds(90)).pipe(Effect.as("prefilled"))),
        Stream.fromIterable(["held body", "more held body"]),
      )
      expect(StallLabel.waiting()).toBe(false)
      const fiber = yield* runForEach(
        source,
        15_000,
        () => during.length > 0,
        () => Effect.sync(() => void during.push(StallLabel.waiting())),
        600_000,
        180_000,
      ).pipe(Effect.forkScoped)
      yield* TestClock.adjust(Duration.seconds(30))
      expect(StallLabel.waiting()).toBe(true)
      yield* TestClock.adjust(Duration.seconds(61))
      expect(Exit.isSuccess(yield* Fiber.await(fiber))).toBe(true)
      expect(during).toEqual([true, true, true])
      expect(StallLabel.waiting()).toBe(false)
    }),
  )

  it.effect("🔴 a cold prefill longer than the gap bound is not a stall: only the prefill bound governs it", () =>
    Effect.gen(function* () {
      const source = Stream.concat(
        Stream.fromEffect(Effect.sleep(Duration.seconds(30)).pipe(Effect.as("first"))),
        Stream.fromIterable(["second", "third"]),
      )
      const seen: string[] = []
      const fiber = yield* runForEach(
        source,
        15_000,
        () => seen.length > 0,
        (value) => Effect.sync(() => void seen.push(value)),
        600_000,
        180_000,
      ).pipe(Effect.forkScoped)
      yield* TestClock.adjust(Duration.seconds(31))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(seen).toEqual(["first", "second", "third"])
    }),
  )

  it.effect("after the first event the gap bound still cuts a reply that stops", () =>
    Effect.gen(function* () {
      const source = Stream.concat(Stream.make("first"), Stream.never)
      const fiber = yield* runForEach(source, 15_000, () => true, () => Effect.void, 600_000, 180_000).pipe(
        Effect.forkScoped,
      )
      yield* TestClock.adjust(Duration.seconds(16))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isSuccess(exit)) return
      const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause)) as LLMError
      expect(error.reason.message).toContain("stopped partway through for 15 seconds")
    }),
  )

  it.effect("a request that never answers is cut by the prefill bound, not the gap bound", () =>
    Effect.gen(function* () {
      let settled = false
      const fiber = yield* runForEach(Stream.never, 15_000, () => false, () => Effect.void, 600_000, 180_000).pipe(
        Effect.ensuring(Effect.sync(() => void (settled = true))),
        Effect.forkScoped,
      )
      yield* TestClock.adjust(Duration.seconds(179))
      expect(settled).toBe(false)
      yield* TestClock.adjust(Duration.seconds(2))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isSuccess(exit)) return
      const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause)) as LLMError
      expect(error.reason.message).toContain("had not started replying 180 seconds")
    }),
  )

  it.effect("fails a connection that produces no events instead of waiting forever", () =>
    Effect.gen(function* () {
      const fiber = yield* runForEach(Stream.never, 5_000, () => false, () => Effect.void).pipe(Effect.forkScoped)
      yield* TestClock.adjust(Duration.seconds(5))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isSuccess(exit)) return
      const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
      expect(error).toBeInstanceOf(LLMError)
      expect((error as LLMError).reason).toMatchObject({ _tag: "Transport", kind: "Timeout" })
      expect((error as LLMError).reason.message).toContain("would not hang indefinitely")
    }),
  )

  it.effect("fails an attempt that never settles, with the one sentence true of both cases", () =>
    Effect.gen(function* () {
      const fiber = yield* runForEach(Stream.never, 3_600_000, () => false, () => Effect.void, 5_000).pipe(
        Effect.forkScoped,
      )
      yield* TestClock.adjust(Duration.seconds(5))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isSuccess(exit)) return
      const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
      expect(error).toBeInstanceOf(LLMError)
      expect((error as LLMError).reason).toMatchObject({ _tag: "Transport", kind: "Stalled" })
      expect((error as LLMError).reason.message).toContain("never delivered its final frame")
      expect((error as LLMError).reason.message).not.toContain("kept streaming")
      expect((error as LLMError).reason.message).not.toContain("sent no data")
    }),
  )

  it.effect("🔴 the ceiling is a STALL, not a truncated reply, so it never provokes a continuation", () =>
    Effect.gen(function* () {
      const source = Stream.tick(Duration.seconds(1)).pipe(Stream.map(() => "tick"))
      const fiber = yield* runForEach(source, 3_600_000, () => true, () => Effect.void, 5_000).pipe(
        Effect.forkScoped,
      )
      yield* TestClock.adjust(Duration.seconds(5))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isSuccess(exit)) return
      const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
      expect(error).toBeInstanceOf(LLMError)
      expect((error as LLMError).reason).toMatchObject({ _tag: "Transport", kind: "Stalled" })
      expect((error as LLMError).reason.message).toContain("never delivered its final frame")
      expect((error as LLMError).reason.message).not.toContain("kept streaming")
      expect(isBrokenResponse(error)).toBe(false)
    }),
  )

  it.effect("passes through a healthy stream unchanged", () =>
    Effect.gen(function* () {
      const values: number[] = []
      yield* runForEach(Stream.fromIterable([1, 2, 3]), 5_000, () => false, (value) =>
        Effect.sync(() => void values.push(value)),
      )
      expect(values).toEqual([1, 2, 3])
    }),
  )

  it.effect("classifies a stall after partial output as an incomplete reply so the runner can continue", () =>
    Effect.gen(function* () {
      let hasOutput = false
      const source = Stream.make("partial").pipe(
        Stream.tap(() => Effect.sync(() => (hasOutput = true))),
        Stream.concat(Stream.never),
      )
      const fiber = yield* runForEach(source, 5_000, () => hasOutput, () => Effect.void).pipe(Effect.forkScoped)
      yield* Effect.yieldNow
      yield* TestClock.adjust(Duration.seconds(5))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isSuccess(exit)) return
      const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
      expect(error).toBeInstanceOf(LLMError)
      expect((error as LLMError).reason).toMatchObject({ _tag: "InvalidProviderOutput" })
      expect((error as LLMError).reason.message).toContain("continue safely")
    }),
  )

  it.effect("also bounds a consumer that stalls after durably committing a partial tool-input event", () =>
    Effect.gen(function* () {
      let durable = false
      const committed = yield* Deferred.make<void>()
      const withPublication = Semaphore.makeUnsafe(1).withPermit
      const fiber = yield* Effect.uninterruptibleMask((restore) =>
        restore(
          runForEach(Stream.make("tool-input-start"), 5_000, () => durable, () =>
            withPublication(
              Effect.sync(() => (durable = true)).pipe(
                Effect.andThen(Deferred.succeed(committed, undefined)),
                Effect.andThen(Effect.never),
              ),
            ),
          ),
        ),
      ).pipe(Effect.forkScoped)
      yield* Deferred.await(committed)
      expect(durable).toBe(true)
      yield* TestClock.adjust(Duration.seconds(5))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isSuccess(exit)) return
      const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
      expect(error).toBeInstanceOf(LLMError)
      expect((error as LLMError).reason).toMatchObject({ _tag: "InvalidProviderOutput" })
      expect((error as LLMError).reason.message).toContain("continue safely")
    }),
  )

  it.effect("passes a healthy consumer exactly once per event", () =>
    Effect.gen(function* () {
      const consumed: number[] = []
      yield* runForEach(Stream.fromIterable([1, 2, 3]), 5_000, () => false, (value) =>
        Effect.sync(() => {
          consumed.push(value)
        }),
      )
      expect(consumed).toEqual([1, 2, 3])
    }),
  )

  it.effect("fails an attempt that never BEGINS replying — the gap no other bound covers", () =>
    Effect.gen(function* () {
      const fiber = yield* runForEach(Stream.never, 3_600_000, () => false, () => Effect.void, 0, 5_000).pipe(
        Effect.forkScoped,
      )
      yield* TestClock.adjust(Duration.seconds(5))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isSuccess(exit)) return
      const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
      expect(error).toBeInstanceOf(LLMError)
      expect((error as LLMError).reason).toMatchObject({ _tag: "Transport", kind: "Timeout" })
      expect((error as LLMError).reason.message).toContain("had not started replying")
      expect((error as LLMError).reason.message).toContain("keeps this turn on THIS model")
    }),
  )

  it.effect("leaves an attempt alone once it has begun replying inside the prefill budget", () =>
    Effect.gen(function* () {
      const source = Stream.tick(Duration.seconds(1)).pipe(Stream.map(() => "tick"))
      const fiber = yield* runForEach(source, 3_600_000, () => true, () => Effect.void, 0, 5_000).pipe(
        Effect.forkScoped,
      )
      yield* TestClock.adjust(Duration.seconds(30))
      yield* Fiber.interrupt(fiber)
      const exit = yield* Fiber.await(fiber)
      if (Exit.isSuccess(exit)) return
      expect(Option.getOrUndefined(Cause.findErrorOption(exit.cause))).toBeUndefined()
    }),
  )

  it.effect("a model thinking for 100 s has started replying: its reasoning reaches the consumer live", () =>
    Effect.gen(function* () {
      const model = Model.make({ id: "qwen", provider: "fake", route: OpenAIChat.route })
      const usage = new Usage({ inputTokens: 1, outputTokens: 1, totalTokens: 2 })
      const llm = {
        stream: () =>
          Stream.tick(Duration.seconds(10)).pipe(
            Stream.take(10),
            Stream.map(() => LLMEvent.reasoningDelta({ id: "r", text: "still weighing the branch " })),
            Stream.concat(
              Stream.fromIterable([
                LLMEvent.textDelta({ id: "t", text: "answer" }),
                LLMEvent.stepFinish({ index: 0, reason: "stop", usage }),
              ]),
            ),
          ),
      } as never
      const turn = ProviderDispatch.streamForTest({
        llm,
        request: LLM.request({ model, messages: [Message.user("reconstruct sub_9DAB0")] }),
        enabled: true,
        budget: 100_000,
      })
      const seen: string[] = []
      const fiber = yield* runForEach(
        turn,
        60_000,
        () => seen.length > 0,
        (event) => Effect.sync(() => void seen.push(event.type)),
        0,
        30_000,
      ).pipe(Effect.forkScoped)
      yield* TestClock.adjust(Duration.seconds(150))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(seen.filter((type) => type === "reasoning-delta")).toHaveLength(10)
      expect(seen).toContain("text-delta")
    }),
  )

  it.effect("a retried attempt is judged on its own output, not on the attempt before it", () =>
    Effect.gen(function* () {
      let calls = 0
      const source = Stream.suspend(() => (++calls === 1 ? Stream.succeed("first") : Stream.never))
      const attempt = runForEach(source, 3_600_000, () => false, () => Effect.void, 0, 5_000)
      const first = yield* attempt.pipe(Effect.forkScoped)
      yield* TestClock.adjust(Duration.millis(1))
      expect(Exit.isSuccess(yield* Fiber.await(first))).toBe(true)
      const fiber = yield* attempt.pipe(Effect.forkScoped)
      yield* TestClock.adjust(Duration.seconds(5))
      const exit = fiber.pollUnsafe()
      yield* Fiber.interrupt(fiber)
      expect(exit !== undefined && Exit.isFailure(exit)).toBe(true)
      if (exit === undefined || Exit.isSuccess(exit)) return
      const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
      expect((error as LLMError).reason.message).toContain("had not started replying")
    }),
  )

  const decoding = (activity: Pulse, seconds: number, charsPerSecond: number) =>
    Stream.tick(Duration.seconds(1)).pipe(
      Stream.take(seconds),
      Stream.map(() => LLMEvent.reasoningDelta({ id: "r", text: "x".repeat(charsPerSecond) })),
      Stream.tap((event) => activity.advance(generatedChars(event))),
    )

  const settle = (fiber: Fiber.Fiber<void, unknown>) =>
    Effect.gen(function* () {
      const exit = yield* Fiber.await(fiber)
      return Exit.isSuccess(exit) ? undefined : (Option.getOrUndefined(Cause.findErrorOption(exit.cause)) as LLMError)
    })

  it.effect("a healthy reply longer than the wall-clock ceiling is allowed to finish (Geryon, 2026-10-19)", () =>
    Effect.gen(function* () {
      const activity = pulse()
      const fiber = yield* runForEach(
        decoding(activity, 1_300, 100),
        800_000,
        () => true,
        () => Effect.void,
        600_000,
        337_000,
        activity,
        outputCapChars(32_768),
      ).pipe(Effect.forkScoped)
      yield* TestClock.adjust(Duration.seconds(1_400))
      expect(yield* settle(fiber)).toBeUndefined()
    }),
  )

  it.effect("a route that only drips is still stopped at the ceiling", () =>
    Effect.gen(function* () {
      const activity = pulse()
      const fiber = yield* runForEach(
        decoding(activity, 3_000, 4),
        800_000,
        () => true,
        () => Effect.void,
        600_000,
        0,
        activity,
        outputCapChars(32_768),
      ).pipe(Effect.forkScoped)
      yield* TestClock.adjust(Duration.seconds(601))
      const error = yield* settle(fiber)
      expect(error?.reason).toMatchObject({ _tag: "Transport", kind: "Stalled" })
      expect(error?.reason.message).toContain("never delivered its final frame")
    }),
  )

  it.effect("a fast reply that runs past its length limit is still stopped", () =>
    Effect.gen(function* () {
      const activity = pulse()
      const fiber = yield* runForEach(
        decoding(activity, 5_000, 200),
        800_000,
        () => true,
        () => Effect.void,
        600_000,
        0,
        activity,
        outputCapChars(16_384),
      ).pipe(Effect.forkScoped)
      yield* TestClock.adjust(Duration.seconds(2_000))
      const error = yield* settle(fiber)
      expect(error?.reason).toMatchObject({ _tag: "Transport", kind: "Stalled" })
      expect(error?.reason.message).toContain("past the length this request allows")
      expect(isBrokenResponse(error)).toBe(false)
    }),
  )
})
