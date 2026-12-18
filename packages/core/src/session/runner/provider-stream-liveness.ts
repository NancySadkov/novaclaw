export * as ProviderStreamLiveness from "./provider-stream-liveness"

import { InvalidProviderOutputReason, LLMError, TransportReason } from "@novaclaw/llm"
import { Clock, Duration, Effect, Stream } from "effect"
import { StallLabel } from "../../util/stall-label"
import { Token } from "../../util/token"
import { ProviderTimeouts } from "@novaclaw/schema/provider-timeouts"

export const RATE_WINDOW_MS = 60_000

export const MIN_DECODE_CHARS_PER_SECOND = Token.charsFromTokens(5)

export const OUTPUT_CAP_SLACK = 2

export const outputCapChars = (maxTokens: number | undefined): number | undefined =>
  maxTokens === undefined || !Number.isFinite(maxTokens) || maxTokens <= 0
    ? undefined
    : Token.charsFromTokens(maxTokens) * OUTPUT_CAP_SLACK

const stallError = (timeoutMs: number, hasOutput: () => boolean) =>
  new LLMError({
    module: "SessionRunner",
    method: "stream",
    reason: hasOutput()
      ? new InvalidProviderOutputReason({
          message:
            `The model reply stopped partway through for ${Math.round(timeoutMs / 1000)} seconds. ` +
            "NovaClaw closed the incomplete reply so it could continue safely.",
        })
      : new TransportReason({
          kind: "Timeout",
          message:
            `The model server sent no data for ${Math.round(timeoutMs / 1000)} seconds. ` +
            "NovaClaw stopped waiting so this turn would not hang indefinitely.",
        }),
  })

const attemptStallError = (timeoutMs: number) =>
  new LLMError({
    module: "SessionRunner",
    method: "stream",
    reason: new TransportReason({
      kind: "Stalled",
      message:
        `The model server did not finish its reply within ${Math.round(timeoutMs / 1000)} seconds: the response never ` +
        "delivered its final frame. NovaClaw stopped the attempt so this turn could not hang indefinitely. " +
        "The partial reply was kept and this attempt is treated as one that did not settle.",
    }),
  })

const runawayError = (elapsedMs: number, streamedChars: number) =>
  new LLMError({
    module: "SessionRunner",
    method: "stream",
    reason: new TransportReason({
      kind: "Stalled",
      message:
        `The model reply ran on for ${Math.round(elapsedMs / 1000)} seconds and ${streamedChars} characters, past the ` +
        "length this request allows, without delivering its final frame. NovaClaw stopped the attempt so this turn " +
        "could not hang indefinitely.",
    }),
  })

export const COLD_PREFILL_TOKENS_PER_SECOND = ProviderTimeouts.COLD_PREFILL_TOKENS_PER_SECOND

export const prefillBoundForPrompt = ProviderTimeouts.coldPrefillBound

export const isPrefillTimeout = (error: unknown): boolean => {
  const reason = (error as { readonly reason?: { readonly _tag?: string; readonly kind?: string } } | undefined)?.reason
  return reason?._tag === "Transport" && reason.kind === "Timeout"
}

const prefillStallError = (timeoutMs: number) =>
  new LLMError({
    module: "SessionRunner",
    method: "stream",
    reason: new TransportReason({
      kind: "Timeout",
      message:
        `The model server had not started replying ${Math.round(timeoutMs / 1000)} seconds after the request was accepted. ` +
        "This model is still loading the prompt, so NovaClaw keeps this turn on THIS model and retries it rather than " +
        "moving the work elsewhere and leaving it to process both.",
    }),
  })

export interface Pulse {
  readonly beat: Effect.Effect<void>
  readonly advance: (chars: number) => Effect.Effect<void>
  readonly last: () => number
  readonly streamed: () => number
}

export const pulse = (): Pulse => {
  let at = Number.NEGATIVE_INFINITY
  let chars = 0
  const beat = Effect.map(Clock.currentTimeMillis, (now) => {
    at = now
  })
  return {
    beat,
    advance: (count) =>
      Effect.andThen(
        Effect.sync(() => {
          chars += Math.max(0, count)
        }),
        beat,
      ),
    last: () => at,
    streamed: () => chars,
  }
}

export const generatedChars = (event: { readonly type: string; readonly text?: unknown }): number =>
  (event.type === "text-delta" || event.type === "reasoning-delta" || event.type === "tool-input-delta") &&
  typeof event.text === "string"
    ? event.text.length
    : 0

export function runForEach<A, E, R, E2, R2>(
  source: Stream.Stream<A, E, R>,
  timeoutMs: number,
  hasOutput: () => boolean,
  consume: (value: A) => Effect.Effect<void, E2, R2>,
  attemptTimeoutMs = 0,
  prefillTimeoutMs = 0,
  activity: Pulse = pulse(),
  capChars?: number,
) {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    let consuming = false
    const consumed = source.pipe(
      Stream.tap(() => activity.beat),
      Stream.runForEach((value) =>
        Effect.sync(() => {
          consuming = true
        }).pipe(
          Effect.andThen(consume(value)),
          Effect.timeoutOrElse({
            duration: Duration.millis(timeoutMs),
            orElse: () => Effect.fail(stallError(timeoutMs, hasOutput)),
          }),
          Effect.ensuring(
            Effect.sync(() => {
              consuming = false
            }).pipe(Effect.andThen(activity.beat)),
          ),
        ),
      ),
    )
    const prefilling = () => prefillTimeoutMs > 0 && activity.last() < startedAt
    const stallWatch = Effect.gen(function* () {
      for (;;) {
        const now = yield* Clock.currentTimeMillis
        if (prefilling()) {
          yield* Effect.sleep(Duration.millis(Math.max(1, Math.min(timeoutMs, prefillTimeoutMs))))
          continue
        }
        const idle = consuming ? 0 : now - Math.max(startedAt, activity.last())
        if (idle >= timeoutMs) return yield* Effect.fail(stallError(timeoutMs, hasOutput))
        yield* Effect.sleep(Duration.millis(Math.max(1, timeoutMs - idle)))
      }
    })
    const watched = Effect.acquireUseRelease(
      Effect.sync(() => StallLabel.enterPhase("provider stream", { waiting: true })),
      () => Effect.raceFirst(consumed, stallWatch),
      (leave) => Effect.sync(leave),
    )
    const ceilingMs = attemptTimeoutMs + Math.max(0, prefillTimeoutMs)
    const ceilingWatch = Effect.gen(function* () {
      if (capChars === undefined) {
        yield* Effect.sleep(Duration.millis(ceilingMs))
        return yield* Effect.fail(attemptStallError(ceilingMs))
      }
      yield* Effect.sleep(Duration.millis(Math.max(0, ceilingMs - RATE_WINDOW_MS)))
      for (;;) {
        const windowStart = yield* Clock.currentTimeMillis
        const before = activity.streamed()
        yield* Effect.sleep(Duration.millis(RATE_WINDOW_MS))
        const now = yield* Clock.currentTimeMillis
        const decoded = activity.streamed() - before
        const elapsed = now - startedAt
        if (activity.streamed() > capChars) return yield* Effect.fail(runawayError(elapsed, activity.streamed()))
        if (decoded * 1000 < MIN_DECODE_CHARS_PER_SECOND * (now - windowStart))
          return yield* Effect.fail(attemptStallError(elapsed))
      }
    })
    const bounded = attemptTimeoutMs > 0 ? Effect.raceFirst(watched, ceilingWatch) : watched
    if (prefillTimeoutMs <= 0) return yield* bounded
    const prefillGuard = Effect.sleep(Duration.millis(prefillTimeoutMs)).pipe(
      Effect.flatMap(() =>
        Effect.suspend(() =>
          activity.last() >= startedAt ? Effect.never : Effect.fail(prefillStallError(prefillTimeoutMs)),
        ),
      ),
    )
    return yield* Effect.raceFirst(bounded, prefillGuard)
  })
}
