export * as ProviderDispatch from "./provider-dispatch"

import { Cause, Duration, Effect, Exit, Option, Stream } from "effect"
import {
  LLM,
  LLMEvent,
  Message,
  type LLMClientShape,
  type LLMError,
  type LLMRequest,
  type Usage,
} from "@novaclaw/llm"
import { Log } from "@novaclaw/schema/log"
import { SessionStatusEvent } from "@novaclaw/schema/session-status-event"
import type { SessionMessage } from "@novaclaw/schema/session-message"
import { EventV2 } from "../../event"
import { StallTaxonomy } from "../../observability/stall-taxonomy"
import { SessionSchema } from "../schema"
import { SessionScheduler } from "../scheduler"
import { ContextBudget } from "./context-budget"
import { ContextPack } from "./context-pack"
import { ProviderRetry } from "./provider-retry"
import { ReasoningBudget } from "./reasoning-budget"
import { CloseThinking } from "./close-thinking"
import { VisceralStream } from "./visceral-stream"
import { LeakedMarkup } from "./leaked-markup"

const thinkingEnabled = CloseThinking.thinkingEnabled

export const answerNow = CloseThinking.answerNow
export const answerQuestion = CloseThinking.answerQuestion
export const answeringNow = CloseThinking.answeringNow

export const withoutHostedReasoning = (request: LLMRequest): LLMRequest => {
  if (CloseThinking.closable(request)) return request
  const input = LLM.requestInput(request)
  return LLM.request({
    ...input,
    providerOptions: {
      ...(input.providerOptions ?? {}),
      openai: { ...(input.providerOptions?.openai ?? {}), reasoningEffort: "none" },
      anthropic: { ...(input.providerOptions?.anthropic ?? {}), thinking: { type: "disabled" } },
      gemini: {
        ...(input.providerOptions?.gemini ?? {}),
        thinkingConfig: {
          ...((input.providerOptions?.gemini?.thinkingConfig as Record<string, unknown> | undefined) ?? {}),
          thinkingBudget: 0,
          includeThoughts: false,
        },
      },
    },
  })
}

const configuredThinking = (request: LLMRequest): boolean | undefined => {
  for (const body of [request.http?.body, request.model.defaults?.http?.body, request.model.route.defaults.http?.body]) {
    const asked = (body as { chat_template_kwargs?: { enable_thinking?: unknown } } | undefined)?.chat_template_kwargs?.enable_thinking
    if (typeof asked === "boolean") return asked
  }
  return undefined
}

const configuredPreserve = (request: LLMRequest): boolean =>
  [request.http?.body, request.model.defaults?.http?.body, request.model.route.defaults.http?.body].some(
    (body) =>
      typeof (body as { chat_template_kwargs?: { preserve_thinking?: unknown } } | undefined)?.chat_template_kwargs
        ?.preserve_thinking === "boolean",
  )

export const withHostedReasoning = (request: LLMRequest): LLMRequest => {
  if (!CloseThinking.closable(request)) return request
  const thinking = configuredThinking(request) === undefined ? { enable_thinking: true } : {}
  const preserve = configuredPreserve(request) ? {} : { preserve_thinking: true }
  if (Object.keys(thinking).length === 0 && Object.keys(preserve).length === 0) return request
  const input = LLM.requestInput(request)
  const kwargsOf = (body: unknown): Record<string, unknown> =>
    (body as { chat_template_kwargs?: Record<string, unknown> } | undefined)?.chat_template_kwargs ?? {}
  const body = (input.http?.body ?? {}) as Record<string, unknown>
  const inherited = {
    ...kwargsOf(request.model.route.defaults.http?.body),
    ...kwargsOf(request.model.defaults?.http?.body),
    ...kwargsOf(body),
  }
  return LLM.request({
    ...input,
    http: {
      ...(input.http ?? {}),
      body: { ...body, chat_template_kwargs: { ...inherited, ...thinking, ...preserve } },
    },
  })
}

export interface PrepareInput {
  readonly request: LLMRequest
  readonly promptCacheKey: string
  readonly contextSize: number | undefined
  readonly prefixCacheRetentionTokens?: number
  readonly imagePatchPixels?: number
  readonly profile?: ContextBudget.Profile
  readonly promptCorrectionTokens?: number
  readonly promptMarginTokens?: number
  readonly minimumResponseReserveTokens?: number
}

export const fitOutput = (request: LLMRequest, context = request.model.route.defaults.limits?.context): LLMRequest => {
  if (context === undefined || !Number.isFinite(context) || context <= 0) return request
  const maxTokens = ContextBudget.outputTokens(
    context,
    request.generation?.maxTokens ?? request.model.route.defaults.limits?.output,
  )
  if (request.generation?.maxTokens === maxTokens) return request
  return LLM.request({ ...LLM.requestInput(request), generation: { ...request.generation, maxTokens } })
}

export const prepare = (input: PrepareInput) => {
  const requestInput = LLM.requestInput(fitOutput(input.request, input.contextSize))
  const openai = (requestInput.providerOptions?.openai ?? {}) as Record<string, unknown>
  const cacheable = LLM.request({
    ...requestInput,
    providerOptions: {
      ...requestInput.providerOptions,
      openai: { ...openai, promptCacheKey: input.promptCacheKey },
    },
  })
  const packed = ContextPack.packRequest({ ...input, request: cacheable })
  const request = packed.changed
    ? LLM.request({ ...LLM.requestInput(cacheable), system: packed.system, messages: packed.messages })
    : cacheable
  return { request, packed }
}

interface StreamInput {
  readonly llm: LLMClientShape
  readonly request: LLMRequest
  readonly preparedOpening?: LLMRequest
  readonly enabled: boolean
  readonly budget: number | undefined
  readonly pace?: ReasoningBudget.Pace
  readonly viscera?: ReasoningBudget.Viscera
  readonly firstResponseMs?: number
  readonly onProgress?: (event: import("@novaclaw/llm").LLMEvent) => Effect.Effect<void>
  readonly onProviderStep?: (step: {
    readonly request: LLMRequest
    readonly usage: Usage | undefined
    readonly providerMetadata: Readonly<Record<string, unknown>> | undefined
    readonly anchorable: boolean
  }) => Effect.Effect<void>
}

const budgeted = (input: Pick<StreamInput, "request" | "enabled" | "budget">): input is Pick<
  StreamInput,
  "request" | "enabled"
> & { readonly budget: number } =>
  input.enabled && input.budget !== undefined && thinkingEnabled(input.request) && CloseThinking.closable(input.request)

export const openingRequest = (input: Pick<StreamInput, "request" | "enabled" | "budget">): LLMRequest =>
  fitOutput(budgeted(input) ? ReasoningBudget.openingRequest({ request: input.request, budget: input.budget }) : input.request)

const build = (input: StreamInput): Stream.Stream<import("@novaclaw/llm").LLMEvent, LLMError> =>
  LeakedMarkup.scrub(generated(input))

const generated = (input: StreamInput): Stream.Stream<import("@novaclaw/llm").LLMEvent, LLMError> => {
  const source = (request: LLMRequest, observation: { readonly anchorable: boolean }) => {
    const sent =
      input.firstResponseMs === undefined ? request : LLM.updateRequest(request, { firstResponseMs: input.firstResponseMs })
    const transcribe = input.viscera?.transcribe
    const provided = input.llm.stream(sent)
    const observed = input.onProgress === undefined ? provided : provided.pipe(Stream.tap((event) => input.onProgress!(event)))
    const stream = transcribe === undefined ? observed : LeakedMarkup.scrub(observed, transcribe)
    if (input.onProviderStep === undefined) return stream
    return stream.pipe(
      Stream.tap((event) =>
        LLMEvent.is.stepFinish(event)
          ? input.onProviderStep!({
              request,
              usage: event.usage,
              providerMetadata: event.providerMetadata,
              anchorable: observation.anchorable,
            })
          : Effect.void,
      ),
    )
  }
  const pace = input.pace !== undefined && CloseThinking.closable(input.request) ? input.pace : undefined
  const viscera = input.viscera
  if (viscera !== undefined && !CloseThinking.closable(input.request))
    return VisceralStream.oneWay(source(input.request, { anchorable: true }), viscera)
  if (!budgeted(input) && pace === undefined && viscera === undefined) return source(input.request, { anchorable: true })
  return ReasoningBudget.stream({
    request: input.request,
    ...(input.preparedOpening === undefined ? {} : { preparedOpening: input.preparedOpening }),
    stream: source,
    budget: budgeted(input) ? input.budget : Number.POSITIVE_INFINITY,
    ...(pace === undefined ? {} : { pace }),
    ...(viscera === undefined ? {} : { viscera }),
  })
}

export const streamForTest = build

export interface Input<E, R> {
  readonly events: EventV2.Interface
  readonly scheduler: SessionScheduler.Interface
  readonly sessionID: SessionSchema.ID
  readonly slot: SessionScheduler.AdmitInput
  readonly maxAttempts: number
  readonly hasOutput: () => boolean
  readonly costTokens?: () => number | undefined
  readonly prefillMs?: () => number | undefined
  readonly hasMoreWork?: () => boolean
  readonly attempt: Effect.Effect<void, E, R>
  readonly leaveQueue?: {
    readonly when: Effect.Effect<void>
    readonly then: () => unknown
  }
  readonly onGranted?: () => Effect.Effect<void>
  readonly timing?: {
    readonly queued?: () => void
    readonly admitted?: () => void
    readonly attemptStarted?: (attempt: number) => void
    readonly attemptSettled?: (attempt: number, outcome: "completed" | "failed" | "interrupted" | "retry") => void
    readonly live?: () => SessionMessage.TurnTiming
  }
}

export interface Restore {
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R>
}

const admission = <E, R>(input: Input<E, R>): Effect.Effect<void> => {
  const leave = input.leaveQueue
  if (leave === undefined) return input.scheduler.admit(input.slot)
  return Effect.raceFirst(input.scheduler.admit(input.slot).pipe(Effect.as(true)), leave.when.pipe(Effect.as(false))).pipe(
    Effect.flatMap((admitted) =>
      admitted
        ? Effect.void
        : input.scheduler
            .release({ sessionID: input.slot.sessionID, deviceKey: input.slot.deviceKey, idle: true })
            .pipe(Effect.andThen(Effect.die(leave.then()))),
    ),
  )
}

const dispatch = <E, R, A, E2, R2>(
  input: Input<E, R>,
  settle: (result: Exit.Exit<void, E>, restore: Restore) => Effect.Effect<A, E2, R2>,
): Effect.Effect<A, E2, R | R2> => {
  const publishTiming = () => {
    const live = input.timing?.live
    return live
      ? Effect.suspend(() =>
          input.events.publish(SessionStatusEvent.Status, {
            sessionID: input.sessionID,
            status: { type: "busy", timing: live() },
          }),
        ).pipe(Effect.ignore)
      : Effect.void
  }
  return Effect.sync(() => input.timing?.queued?.()).pipe(
    Effect.andThen(publishTiming()),
    Effect.andThen(admission(input)),
    Effect.andThen(input.onGranted?.() ?? Effect.void),
    Effect.tap(() => Effect.sync(() => input.timing?.admitted?.()).pipe(Effect.andThen(publishTiming()))),
    Effect.andThen(
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          let attempt = 1
          input.timing?.attemptStarted?.(attempt)
          yield* publishTiming()
          const runAttempt = () =>
            restore(
              Effect.raceFirst(
                input.attempt,
                input.scheduler
                  .awaitRevocation(input.slot)
                  .pipe(Effect.flatMap((revoked) => (revoked ? Effect.interrupt : Effect.never))),
              ),
            )
          let result = yield* runAttempt().pipe(Effect.exit)
          while (result._tag === "Failure" && !Cause.hasInterrupts(result.cause)) {
            if (input.hasOutput() || attempt >= input.maxAttempts) break
            const transient = Option.getOrUndefined(Cause.findErrorOption(result.cause))
            if (!ProviderRetry.isRetryableBeforeOutput(transient)) break
            input.timing?.attemptSettled?.(attempt, "retry")
            const delay = ProviderRetry.retryDelayMs(attempt, transient.retryAfterMs)
            StallTaxonomy.recordFailure({
              cause: `provider-failure: ${transient.reason._tag}: ${transient.message}`,
              session: input.sessionID,
              classification: "provider-failure",
            })
            yield* Log.event("session.provider.attempt.retry", {
              "session.id": input.sessionID,
              attempt,
              "session.attempts.max": input.maxAttempts,
              "session.provider.reason": transient.reason._tag,
              "session.provider.message": transient.message,
            })
            yield* input.events
              .publish(SessionStatusEvent.Status, {
                sessionID: input.sessionID,
                status: {
                  type: "retry",
                  attempt: attempt + 1,
                  message: ProviderRetry.statusMessage(transient),
                  next: Date.now() + delay,
                },
              })
              .pipe(Effect.ignore)
            yield* restore(Effect.sleep(Duration.millis(delay)))
            attempt++
            input.timing?.attemptStarted?.(attempt)
            yield* publishTiming()
            result = yield* runAttempt().pipe(Effect.exit)
          }
          input.timing?.attemptSettled?.(
            attempt,
            result._tag === "Success" ? "completed" : Cause.hasInterrupts(result.cause) ? "interrupted" : "failed",
          )
          yield* publishTiming()
          const costTokens = result._tag === "Success" ? input.costTokens?.() : undefined
          const prefillMs = input.prefillMs?.()
          if (costTokens !== undefined || (prefillMs ?? 0) > 0)
            yield* input.scheduler.report({
              sessionID: input.slot.sessionID,
              deviceKey: input.slot.deviceKey,
              costTokens: costTokens ?? 0,
              ...((prefillMs ?? 0) > 0 ? { prefillMs } : {}),
            })
          yield* input.scheduler.release({ ...input.slot, midTurn: true })
          return yield* settle(result, restore)
        }),
      ),
    ),
    Effect.ensuring(
      Effect.suspend(() =>
        input.scheduler.release({
          ...input.slot,
          ...(input.hasMoreWork === undefined || input.hasMoreWork() ? {} : { idle: true }),
        }),
      ),
    ),
  )
}

export type Plan =
  | { readonly kind: "generate"; readonly input: StreamInput }
  | { readonly kind: "refuse"; readonly stream: Stream.Stream<import("@novaclaw/llm").LLMEvent, LLMError> }

export const generate = (input: StreamInput): Plan => ({ kind: "generate", input })

export const refuse = (stream: Stream.Stream<import("@novaclaw/llm").LLMEvent, LLMError>): Plan => ({
  kind: "refuse",
  stream,
})

export const openWith = <E, R, A, E2, R2>(
  input: Omit<Input<E, R>, "attempt"> & {
    readonly plan: Plan
    readonly consume: (stream: Stream.Stream<import("@novaclaw/llm").LLMEvent, LLMError>) => Effect.Effect<void, E, R>
  },
  settle: (result: Exit.Exit<void, E>, restore: Restore) => Effect.Effect<A, E2, R2>,
): Effect.Effect<A, E2, R | R2> => {
  const { plan, consume, ...bracket } = input
  return dispatch({ ...bracket, attempt: consume(plan.kind === "generate" ? build(plan.input) : plan.stream) }, settle)
}

export const run = <E, R>(input: Input<E, R>): Effect.Effect<Exit.Exit<void, E>, never, R> =>
  dispatch(input, (result) => Effect.succeed(result))

export const open = <E, R>(
  input: Omit<Input<E, R>, "attempt"> & {
    readonly plan: Plan
    readonly consume: (stream: Stream.Stream<import("@novaclaw/llm").LLMEvent, LLMError>) => Effect.Effect<void, E, R>
  },
): Effect.Effect<Exit.Exit<void, E>, never, R> => openWith(input, (result) => Effect.succeed(result))

export const runAndSettle = <E, R, A, E2, R2>(
  input: Input<E, R>,
  settle: (result: Exit.Exit<void, E>, restore: Restore) => Effect.Effect<A, E2, R2>,
): Effect.Effect<A, E2, R | R2> => dispatch(input, settle)
