export * as SessionJoin from "./join"

import { Context, Duration, Effect, Layer, Stream } from "effect"
import { Database } from "../database/database"
import { EventV2 } from "../event"
import { makeLocationNode } from "../effect/app-node"
import { SessionEvent } from "./event"
import { SessionExecutionAttempt } from "./execution-attempt"
import type { SessionSchema } from "./schema"
import { SessionStore } from "./store"
export { JOIN_TIMEOUT_MS } from "./join-deadline"
import { JOIN_TIMEOUT_MS } from "./join-deadline"

export interface ProviderError {
  readonly message: string
  readonly tag?: string
  readonly retryable?: boolean
  readonly status?: number
  readonly count: number
}

export interface Outcome {
  readonly completed: boolean
  readonly result?: string
  readonly generatedTokens: number
  readonly generatedAnyTokens: boolean
  readonly providerErrors: ReadonlyArray<ProviderError>
  readonly halted?: SessionExecutionAttempt.HaltedState
}

export interface Interface {
  readonly awaitCompletion: (input: {
    readonly childID: SessionSchema.ID
    readonly timeoutMs: number
  }) => Effect.Effect<Outcome>
}

export interface Parts {
  readonly events: EventV2.Interface
  readonly session: (childID: SessionSchema.ID) => Effect.Effect<SessionSchema.Info | undefined>
  readonly sequence: (childID: SessionSchema.ID) => Effect.Effect<number>
  readonly attempt: (childID: SessionSchema.ID) => Effect.Effect<SessionExecutionAttempt.Info | undefined>
}

export const HALT_POLL_INTERVAL = Duration.seconds(2)

const render = (result: unknown): string =>
  typeof result === "string" ? result : result === undefined ? "" : JSON.stringify(result)

export const fromParts = (parts: Parts): Interface => ({
  awaitCompletion: ({ childID, timeoutMs }) =>
    Effect.gen(function* () {
      const after = yield* parts.sequence(childID)
      const current = yield* parts.session(childID)
      let completed: EventV2.Payload<typeof SessionEvent.Completed> | undefined
      let generatedTokens = 0
      let generatedAnyTokens = false
      const failures = new Map<string, ProviderError>()
      const consume = (event: EventV2.Payload) => {
        if (event.type === SessionEvent.Completed.type) {
          completed = event as EventV2.Payload<typeof SessionEvent.Completed>
          return
        }
        if (event.type === SessionEvent.Step.Ended.type) {
          const ended = event as EventV2.Payload<typeof SessionEvent.Step.Ended>
          const count = Math.max(0, ended.data.tokens.output) + Math.max(0, ended.data.tokens.reasoning)
          generatedTokens += count
          generatedAnyTokens ||= count > 0
          return
        }
        if (
          event.type === SessionEvent.Text.Progress.type ||
          event.type === SessionEvent.Text.Ended.type ||
          event.type === SessionEvent.Reasoning.Progress.type ||
          event.type === SessionEvent.Reasoning.Ended.type ||
          event.type === SessionEvent.Tool.Input.Progress.type ||
          event.type === SessionEvent.Tool.Input.Ended.type
        ) {
          const data = event.data as { readonly delta?: unknown; readonly text?: unknown }
          generatedAnyTokens ||=
            (typeof data.delta === "string" && data.delta.length > 0) ||
            (typeof data.text === "string" && data.text.length > 0)
          return
        }
        if (event.type !== SessionEvent.Step.Failed.type) return
        const failed = event as EventV2.Payload<typeof SessionEvent.Step.Failed>
        const error = failed.data.error
        const key = JSON.stringify([error._tag, error.status, error.retryable, error.message])
        const previous = failures.get(key)
        failures.set(key, {
          message: error.message,
          ...(error._tag === undefined ? {} : { tag: error._tag }),
          ...(error.retryable === undefined ? {} : { retryable: error.retryable }),
          ...(error.status === undefined ? {} : { status: error.status }),
          count: (previous?.count ?? 0) + 1,
        })
      }
      const durable = parts.events.durable({ aggregateID: childID, after })
      if (current?.result !== undefined) {
        const through = yield* parts.sequence(childID)
        yield* durable.pipe(
          Stream.take(Math.max(0, through - after)),
          Stream.runForEach((event) => Effect.sync(() => consume(event))),
        )
        return {
          completed: true,
          result: render(current.result),
          generatedTokens,
          generatedAnyTokens,
          providerErrors: [...failures.values()],
        } satisfies Outcome
      }

      const stream = durable.pipe(
        Stream.takeUntil((event) => event.type === SessionEvent.Completed.type),
        Stream.runForEach((event) => Effect.sync(() => consume(event))),
      )
      const watchForHalt = Effect.gen(function* () {
        while (true) {
          const attempt = yield* parts.attempt(childID)
          if (attempt !== undefined && SessionExecutionAttempt.halted(attempt.state)) return attempt.state
          yield* Effect.sleep(HALT_POLL_INTERVAL)
        }
      })
      const wake = yield* Effect.raceFirst(
        stream.pipe(Effect.as({ kind: "completed" } as const)),
        watchForHalt.pipe(Effect.map((state) => ({ kind: "halted", state }) as const)),
      ).pipe(
        Effect.timeoutOrElse({
          duration: timeoutMs,
          orElse: () => Effect.succeed({ kind: "timed-out" } as const),
        }),
      )
      const diagnostics = { generatedTokens, generatedAnyTokens, providerErrors: [...failures.values()] }
      if (wake.kind !== "halted")
        return completed === undefined
          ? ({ completed: false, ...diagnostics } satisfies Outcome)
          : ({ completed: true, result: render(completed.data.result), ...diagnostics } satisfies Outcome)

      const through = yield* parts.sequence(childID)
      const settledRow = yield* parts.session(childID)
      if (settledRow?.result !== undefined)
        return { completed: true, result: render(settledRow.result), ...diagnostics } satisfies Outcome
      yield* durable.pipe(
        Stream.take(Math.max(0, through - after)),
        Stream.runForEach((event) => Effect.sync(() => consume(event))),
      )
      if (completed !== undefined)
        return { completed: true, result: render(completed.data.result), ...diagnostics } satisfies Outcome
      return { completed: false, halted: wake.state, ...diagnostics } satisfies Outcome
    }).pipe(Effect.orDie),
})

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/SessionJoin") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2.Service
    const sessions = yield* SessionStore.Service
    const attempts = yield* SessionExecutionAttempt.Service
    const { db } = yield* Database.Service
    return Service.of(
      fromParts({
        events,
        session: (childID) => sessions.get(childID),
        sequence: (childID) => EventV2.latestSequence(db, childID),
        attempt: (childID) => attempts.get(childID),
      }),
    )
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [EventV2.node, SessionStore.node, Database.node, SessionExecutionAttempt.node],
})
